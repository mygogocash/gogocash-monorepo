# Unknown deployment names with `NODE_ENV=production` fail closed as production

- Lesson: Treat `NODE_ENV=production` as a production deployment unless `RAILWAY_ENVIRONMENT_NAME` is one of the explicitly allowlisted non-production names; never default an unknown or missing name to non-production.
- Why: An environment counts as non-production only when it is positively named as one. An unknown or missing name with `NODE_ENV=production` must refuse to start on Postgres unless `POSTGRES_PRODUCTION_ENABLED` is on.
- Source: #6597, #6623 (#6408)
