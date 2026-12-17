import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';
import createNextIntlPlugin from 'next-intl/plugin';
import { parseClientEnv } from './src/env-schema';
import { assertNoMocksInProduction, isProductionRun } from './src/mock-guard';
import { buildHeaderRules } from './src/security-headers';
import { parseServerEnv, resolveApiBaseUrl } from './src/server-env';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

export default function config(phase: string): NextConfig {
  // The mock guard needs the env here (and parsing it checks every format, the analytics id
  // included); the strict checks (required values, https) live in src/env.ts and run when the app
  // code is built.
  const env = parseClientEnv(
    {
      NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
      NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
      NEXT_PUBLIC_BOT_USERNAME: process.env.NEXT_PUBLIC_BOT_USERNAME,
      NEXT_PUBLIC_API_MOCKS: process.env.NEXT_PUBLIC_API_MOCKS,
      NEXT_PUBLIC_SUPPORT_URL: process.env.NEXT_PUBLIC_SUPPORT_URL,
      NEXT_PUBLIC_TELEGRAM_CHANNEL_URL: process.env.NEXT_PUBLIC_TELEGRAM_CHANNEL_URL,
      // Checked here too, so a malformed id stops `next build` before any page is compiled.
      NEXT_PUBLIC_ANALYTICS_SITE_ID: process.env.NEXT_PUBLIC_ANALYTICS_SITE_ID,
    },
    { production: false },
  );
  // Mocks are refused here, in the config itself, so no page or layout has to import env.ts first.
  // (isProductionRun explains why `next typegen` is not treated as a production run.)
  assertNoMocksInProduction({
    isProduction: isProductionRun(phase, process.argv),
    mocks: env.NEXT_PUBLIC_API_MOCKS,
  });

  // The server-only API URL is checked whenever this config is evaluated (`next dev`, `next build`,
  // `next start`), so a typo fails instead of silently turning every server-rendered price off.
  // The production image runs the standalone server.js, which never evaluates this file: there the
  // same parseServerEnv runs in apps/web/docker/start.mjs before the server starts.
  parseServerEnv({ API_INTERNAL_URL: process.env.API_INTERNAL_URL });

  // Uploaded catalog pictures (D-105) live at `/media/<sha256>.<ext>` of the site. In production
  // the site's proxy (Caddy) sends that path to the API; the dev server has no proxy in front, so
  // it forwards the path itself. Not with mocks (no API to ask) or without an API URL.
  const isDev = phase === PHASE_DEVELOPMENT_SERVER;
  const mediaApiBase = resolveApiBaseUrl(
    { API_INTERNAL_URL: process.env.API_INTERNAL_URL },
    env.NEXT_PUBLIC_API_URL,
  ).replace(/\/+$/, '');
  const devMediaRewrite =
    isDev && env.NEXT_PUBLIC_API_MOCKS.length === 0 && mediaApiBase !== ''
      ? [{ source: '/media/:file', destination: `${mediaApiBase}/media/:file` }]
      : [];

  const nextConfig: NextConfig = {
    reactStrictMode: true,
    poweredByHeader: false,
    // Standalone output (server.js + traced files) only for the production image: apps/web/Dockerfile
    // sets NEXT_OUTPUT=standalone in its build stage. Local builds and `next start` stay as they were.
    output: process.env.NEXT_OUTPUT === 'standalone' ? 'standalone' : undefined,
    // The share pictures (app/og) are drawn while the site is built and served as files. The fonts
    // and tokens.css they are drawn from are needed only then, so they stay out of the traced
    // files: the production image carries no source (apps/web/Dockerfile checks that it does not).
    // (Next matches these patterns on Linux, where the image is built; on Windows `**` finds nothing.)
    outputFileTracingExcludes: {
      '/og/[[]file[]]': ['./src/**/*', '../../packages/ui/tokens.css'],
    },
    // @repo/ui is consumed as TypeScript source (no build step).
    transpilePackages: ['@repo/ui'],
    // Imports from the @repo/ui barrel are rewritten to the single component modules used, so a
    // page does not pay for the whole component set (the package is marked side-effect free).
    experimental: { optimizePackageImports: ['@repo/ui'] },
    // Linting runs once, from the root flat config (`npm run lint`, CI), not again inside builds.
    eslint: { ignoreDuringBuilds: true },
    // Next.js streams a page's metadata AFTER the first chunk of the body (the <title> and the meta
    // tags land in <body>) for every client it does not know as a crawler. Lighthouse reads only
    // <head> for its meta-description audit, and some link-preview fetchers read no further than the
    // head. Matching every user agent makes the metadata part of <head> for everyone; the landing's
    // metadata is built from texts (no API call), so nothing is waited for.
    // RULE: `generateMetadata` never goes to the network or to the API: metadata comes from i18n and
    // static data only. With this setting the first byte waits for the metadata, so a fetch there
    // would delay every visitor's TTFB (a unit test guards it: metadata-no-network.test.ts).
    htmlLimitedBots: /.*/,
    headers: () => Promise.resolve(buildHeaderRules({ isDev })),
    ...(devMediaRewrite.length > 0 ? { rewrites: () => Promise.resolve(devMediaRewrite) } : {}),
  };
  return withNextIntl(nextConfig);
}
