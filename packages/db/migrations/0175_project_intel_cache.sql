CREATE TABLE "project_intel_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"normalized_key" text NOT NULL,
	"kind" text DEFAULT 'auto' NOT NULL,
	"display_name" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source_kind" text DEFAULT 'live_search' NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_intel_cache_kind_check" CHECK ("project_intel_cache"."kind" in ('game', 'company', 'auto'))
);
--> statement-breakpoint
ALTER TABLE "project_intel_cache" ADD CONSTRAINT "project_intel_cache_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_intel_cache_workspace_key_kind_idx" ON "project_intel_cache" USING btree ("workspace_id","normalized_key","kind");--> statement-breakpoint
CREATE INDEX "project_intel_cache_workspace_expires_idx" ON "project_intel_cache" USING btree ("workspace_id","expires_at");