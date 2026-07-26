import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(__filename)
const workspaceRoot = path.resolve(dirname, '../..')
/**
 * These headers are evaluated when this config loads during `next build` and
 * are then baked into .next/routes-manifest.json — runtime variables cannot
 * change them, so the Dockerfile has to forward every signal below as a build
 * ARG. NODE_ENV is the backstop: the Dockerfile sets it itself, so a production
 * image counts as hosted even if an ARG is ever forgotten, rather than silently
 * shipping without HSTS.
 */
export function resolveLearnHostedFlag(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (
    ['preview', 'production'].includes(env.GOGOCASH_ENV?.trim().toLowerCase() ?? '') ||
    Boolean(env.RAILWAY_ENVIRONMENT_NAME?.trim()) ||
    env.NODE_ENV?.trim().toLowerCase() === 'production'
  )
}

const hosted = resolveLearnHostedFlag()

function resolveOrigin(value: string | undefined, fallback: string): string {
  try {
    return new URL(value?.trim() || fallback).origin
  } catch {
    return fallback
  }
}

const apiOrigin = resolveOrigin(
  process.env.GOGOCASH_API_URL,
  hosted ? 'https://api.gogocash.co' : 'http://localhost:8080',
)
// The Learn header search form posts cross-origin to the customer app, so that
// origin must be named in form-action or the browser blocks every search.
const customerOrigin = resolveOrigin(
  process.env.GOGOCASH_CUSTOMER_ORIGIN,
  hosted ? 'https://app.gogocash.co' : 'http://localhost:8081',
)

export function buildLearnSecurityHeaders(
  isHosted: boolean,
  publicApiOrigin: string,
  publicCustomerOrigin: string,
) {
  const contentSecurityPolicy = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    `form-action 'self' ${publicCustomerOrigin}`,
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https://fonts.gstatic.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
    `connect-src 'self' ${publicApiOrigin}`,
    "worker-src 'self' blob:",
    "frame-src 'self'",
    ...(isHosted ? ['upgrade-insecure-requests'] : []),
  ].join('; ')

  return [
    { key: 'Content-Security-Policy', value: contentSecurityPolicy },
    { key: 'Referrer-Policy', value: 'no-referrer' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'X-Frame-Options', value: 'DENY' },
    {
      key: 'Permissions-Policy',
      value: 'camera=(), microphone=(), geolocation=(), payment=()',
    },
    ...(isHosted
      ? [
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains',
          },
        ]
      : []),
  ]
}

export const learnSecurityHeaders = buildLearnSecurityHeaders(hosted, apiOrigin, customerOrigin)

const nextConfig: NextConfig = {
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  output: 'standalone',
  images: {
    localPatterns: [
      {
        pathname: '/api/media/file/**',
      },
    ],
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: learnSecurityHeaders,
      },
    ]
  },
  typescript: {
    // Docker runs `tsc --noEmit` as a separate, lower-memory gate before
    // building. Keeping the processes separate prevents Next's build worker
    // from exceeding Railway's 2 GB build ceiling.
    ignoreBuildErrors: process.env.CMS_DOCKER_SKIP_DUPLICATE_TYPECHECK === '1',
  },
  webpack: (webpackConfig) => {
    webpackConfig.resolve.extensionAlias = {
      '.cjs': ['.cts', '.cjs'],
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
      '.mjs': ['.mts', '.mjs'],
    }

    return webpackConfig
  },
  turbopack: {
    root: workspaceRoot,
  },
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
