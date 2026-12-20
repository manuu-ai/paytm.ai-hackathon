const demoMode = (process.env.DEMO_MODE ?? 'true') === 'true';
const authSecret = process.env.AUTH_SECRET ?? 'dev-secret-change-me';
const webhookSecret = process.env.WEBHOOK_SECRET ?? 'dev-webhook-secret-change-me';

export function validateConfig(env = { demoMode, authSecret, webhookSecret }) {
  if (!env.demoMode && (env.authSecret === 'dev-secret-change-me' || env.authSecret === 'change-me-in-prod' || env.authSecret.length < 16)) {
    throw new Error('AUTH_SECRET must be set to a strong secret (min 16 chars) when DEMO_MODE=false');
  }
  if (!env.demoMode && (env.webhookSecret === 'dev-webhook-secret-change-me' || env.webhookSecret.length < 16)) {
    throw new Error('WEBHOOK_SECRET must be set to a strong secret (min 16 chars) when DEMO_MODE=false');
  }
}
validateConfig();

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://mc:mc@127.0.0.1:5439/momentcover',
  authSecret,
  webhookSecret,
  corsOrigin: (process.env.CORS_ORIGIN ?? 'http://localhost:5002,http://localhost:3000').split(',').map((s) => s.trim()).filter(Boolean),
  demoMode,
  anthropicKey: process.env.ANTHROPIC_API_KEY ?? '',
  model: process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-5',
  maxOffersPerDay: Number(process.env.MAX_OFFERS_PER_DAY ?? 3),
  commissionRate: 0.2,
};
