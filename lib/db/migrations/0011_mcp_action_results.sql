ALTER TABLE "mcp_action_receipts" ALTER COLUMN "list_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_action_receipts" ADD COLUMN "result" jsonb;