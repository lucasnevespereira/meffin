import { config } from 'dotenv';
import { defineConfig } from 'drizzle-kit';

// Same order as Next.js: .env.local wins over .env, and real environment variables over both.
config({ path: ['.env.local', '.env'], quiet: true });

export default defineConfig({
  schema: './lib/db/schema.ts',
  out: './lib/db/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  }
});
