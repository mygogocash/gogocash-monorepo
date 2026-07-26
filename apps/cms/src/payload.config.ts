import { mongooseAdapter } from '@payloadcms/db-mongodb'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'path'
import { buildConfig } from 'payload'
import { fileURLToPath } from 'url'
import sharp from 'sharp'

import { LearnArticles } from './collections/LearnArticles'
import { LearnCategories } from './collections/LearnCategories'
import { Media } from './collections/Media'
import { Users } from './collections/Users'
import { buildAllowedOrigins } from './lib/allowedOrigins'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

// Browser origins allowed to call the Payload REST API (Learn hub + landing +
// customer app), including preview and any extra origins from PAYLOAD_CORS_ORIGINS.
const allowedOrigins = buildAllowedOrigins(process.env)

export default buildConfig({
  serverURL: process.env.PAYLOAD_PUBLIC_SERVER_URL || undefined,
  admin: {
    user: Users.slug,
    importMap: {
      baseDir: path.resolve(dirname),
    },
    meta: {
      titleSuffix: ' · GoGoCash Learn CMS',
    },
  },
  collections: [Users, Media, LearnCategories, LearnArticles],
  editor: lexicalEditor(),
  secret: process.env.PAYLOAD_SECRET || '',
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
  db: mongooseAdapter({
    url: process.env.DATABASE_URI || process.env.DATABASE_URL || '',
  }),
  sharp,
  cors: allowedOrigins,
  csrf: allowedOrigins,
})
