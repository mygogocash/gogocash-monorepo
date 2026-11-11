/**
 * Mongoose 9.11 types `find`, `findOne` and `findById` as
 * `const Projection extends ProjectionType<T>`. This package typechecks with
 * `strictNullChecks: false` (apps/api/tsconfig.json), so the `null` call sites
 * pass for "no projection" satisfies that constraint. TypeScript then infers
 * `Projection` as the whole `ProjectionType<T>` union, and `ApplyProjection`
 * distributes it into `Omit<T, never> | Pick<T, never> | T`, a union with no
 * fields.
 *
 * These overloads merge ahead of the library ones. `null` means the full
 * document. An `options.projection` value still uses the library overloads.
 * `TSchema = any` is copied from mongoose's `Model` so the declarations merge.
 */
declare module 'mongoose' {
  interface Model<
    TRawDocType,
    TQueryHelpers = {},
    TInstanceMethods = {},
    TVirtuals = {},
    THydratedDocumentType = HydratedDocument<
      TRawDocType,
      TVirtuals & TInstanceMethods,
      TQueryHelpers,
      TVirtuals
    >,
    TSchema = any,
    TLeanResultType = Default__v<Require_id<TRawDocType>>,
  > {
    find<ResultDoc = THydratedDocumentType>(
      filter: QueryFilter<TRawDocType>,
      projection: null,
      options?:
        (QueryOptions<TRawDocType> & { projection?: null | undefined }) | null,
    ): QueryWithHelpers<
      HasLeanOption<TSchema> extends true ? TLeanResultType[] : ResultDoc[],
      ResultDoc,
      TQueryHelpers,
      TLeanResultType,
      'find',
      TInstanceMethods & TVirtuals
    >;
    findOne<ResultDoc = THydratedDocumentType>(
      filter: QueryFilter<TRawDocType>,
      projection: null,
      options?:
        (QueryOptions<TRawDocType> & { projection?: null | undefined }) | null,
    ): QueryWithHelpers<
      HasLeanOption<TSchema> extends true
        ? TLeanResultType | null
        : ResultDoc | null,
      ResultDoc,
      TQueryHelpers,
      TLeanResultType,
      'findOne',
      TInstanceMethods & TVirtuals
    >;
    findById<ResultDoc = THydratedDocumentType>(
      id: unknown,
      projection: null,
      options?:
        (QueryOptions<TRawDocType> & { projection?: null | undefined }) | null,
    ): QueryWithHelpers<
      HasLeanOption<TSchema> extends true
        ? TLeanResultType | null
        : ResultDoc | null,
      ResultDoc,
      TQueryHelpers,
      TLeanResultType,
      'findOne',
      TInstanceMethods & TVirtuals
    >;
  }
}
