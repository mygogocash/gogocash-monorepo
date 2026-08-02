type QuestRecord = Record<string, any>;
type QuestDocumentLike = QuestRecord & {
  toObject?: () => QuestRecord;
};

/**
 * The only fields of a stored banner asset the campaign editor renders. Every
 * other field on the asset — `owner_key`, `owner_attempt_token`, `bucket`,
 * `object_key` — is command or storage material that stays server-side.
 *
 * `url` is excluded too, and not because it is secret: the flat `banner_en`
 * style field already carries it (see `commitQuest`, which writes both), so
 * repeating it here would give the editor two sources for one image.
 */
const BANNER_PROVENANCE_FIELDS = [
  'sha256',
  'original_name',
  'content_type',
  'uploaded_at',
] as const;

/**
 * Which banner slots are backed by a managed asset, and the provenance to show
 * for them.
 *
 * The editor needs to tell three states apart: a slot with a managed asset, a
 * slot holding only a flat legacy URL, and an empty one. The flat URL alone
 * cannot distinguish the first two, and `banner_assets` itself may not be sent
 * to the client. A projection carries the answer without the ownership fields.
 *
 * A slot present but empty still counts as managed — presence is the signal,
 * the provenance fields are best effort.
 */
function bannerAssetProvenance(assets: unknown): QuestRecord {
  if (!assets || typeof assets !== 'object') return {};
  return Object.fromEntries(
    Object.entries(assets as QuestRecord)
      .filter(([, asset]) => Boolean(asset) && typeof asset === 'object')
      .map(([role, asset]) => [
        role,
        Object.fromEntries(
          BANNER_PROVENANCE_FIELDS.filter((field) => field in asset).map(
            (field) => [field, asset[field]],
          ),
        ),
      ]),
  );
}

/**
 * Admin Quest responses expose editable/auditable campaign fields, never
 * command idempotency material, actor identifiers, or object-storage ownership
 * metadata. Those fields remain server-side for CAS, replay, and cleanup.
 */
export function sanitizeAdminQuestRecord(
  quest: QuestDocumentLike,
): QuestRecord {
  const record =
    typeof quest?.toObject === 'function' ? quest.toObject() : quest;
  const {
    revision_request_key: _revisionRequestKey,
    revision_payload_hash: _revisionPayloadHash,
    publish_request_key: _publishRequestKey,
    publish_payload_hash: _publishPayloadHash,
    revision_created_by: _revisionCreatedBy,
    published_by: _publishedBy,
    banner_assets: bannerAssets,
    media_command_key: _mediaCommandKey,
    media_attempt_token: _mediaAttemptToken,
    qa_marker: _qaMarker,
    legacy_payout_config_checksum: _legacyPayoutConfigChecksum,
    legacy_payout_resolution_command_key: _legacyPayoutResolutionCommandKey,
    legacy_payout_resolution_plan_checksum: _legacyPayoutResolutionPlanChecksum,
    ...adminQuest
  } = record;
  return {
    ...adminQuest,
    banner_asset_provenance: bannerAssetProvenance(bannerAssets),
  };
}
