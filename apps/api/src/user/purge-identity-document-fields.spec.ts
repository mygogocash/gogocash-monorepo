import {
  IDENTITY_DOCUMENT_FIELDS,
  buildPurgeUpdate,
  identityDocumentFilter,
  parsePurgeOptions,
  populatedIdentityDocumentFilter,
} from '../../scripts/purge-identity-document-fields';

/**
 * The script destroys identity numbers that exist nowhere else, so the argument
 * parsing and the filters are worth pinning independently of a database.
 */
describe('purge-identity-document-fields', () => {
  describe('parsePurgeOptions', () => {
    it('given no flags > then dry run is the default', () => {
      expect(parsePurgeOptions([]).apply).toBe(false);
    });

    it('given --apply > then it writes', () => {
      expect(parsePurgeOptions(['--apply']).apply).toBe(true);
    });

    it('given both --apply and --dry-run > then dry run wins', () => {
      // An operator passing both is contradicting themselves. This script
      // destroys data that cannot be re-derived, so ambiguity must never resolve
      // to the destructive reading.
      expect(parsePurgeOptions(['--apply', '--dry-run']).apply).toBe(false);
      expect(parsePurgeOptions(['--dry-run', '--apply']).apply).toBe(false);
    });
  });

  describe('filters', () => {
    it('given the purge filter > then it matches a document carrying either key', () => {
      expect(identityDocumentFilter()).toEqual({
        $or: [{ id_card: { $exists: true } }, { passport: { $exists: true } }],
      });
    });

    it('given the purge filter > then an empty-string default is still purged', () => {
      // An `id_card: ''` key is a column that invites the next reader to start
      // using it again, so the filter is `$exists` rather than a truthiness
      // check. Asserted because narrowing it to non-empty values would leave the
      // field present on most documents and look like success.
      const filter = identityDocumentFilter();
      for (const clause of filter.$or) {
        expect(Object.values(clause)[0]).toEqual({ $exists: true });
      }
    });

    it('given the reporting filter > then it counts only real numbers', () => {
      // This is the count the operator reads before committing, so it must mean
      // "documents where APPLY destroys something", not "documents touched".
      expect(populatedIdentityDocumentFilter()).toEqual({
        $or: [
          { id_card: { $exists: true, $nin: ['', null] } },
          { passport: { $exists: true, $nin: ['', null] } },
        ],
      });
    });
  });

  describe('buildPurgeUpdate', () => {
    it('given the update > then it unsets rather than blanks', () => {
      // `$set: ''` would leave the key present, which is the state this purge
      // exists to remove — and the fields are no longer on the schema, so a
      // blank write would re-add columns Mongoose can no longer see.
      expect(buildPurgeUpdate()).toEqual({
        $unset: { id_card: '', passport: '' },
      });
    });

    it('given the field list > then it covers exactly the withdrawn fields', () => {
      expect([...IDENTITY_DOCUMENT_FIELDS]).toEqual(['id_card', 'passport']);
    });
  });
});
