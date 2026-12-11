CREATE TABLE "candidate_reject_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"candidate_id" uuid NOT NULL,
	"role_category" text DEFAULT '其他' NOT NULL,
	"job_title" text,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"context_hash" text NOT NULL,
	"model" text,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "candidate_reject_suggestions" ADD CONSTRAINT "candidate_reject_suggestions_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_reject_suggestions" ADD CONSTRAINT "candidate_reject_suggestions_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_reject_suggestions_workspace_candidate_idx" ON "candidate_reject_suggestions" USING btree ("workspace_id","candidate_id");--> statement-breakpoint
CREATE INDEX "candidate_reject_suggestions_workspace_expires_idx" ON "candidate_reject_suggestions" USING btree ("workspace_id","expires_at");--> statement-breakpoint
CREATE INDEX "candidate_reject_suggestions_workspace_role_idx" ON "candidate_reject_suggestions" USING btree ("workspace_id","role_category","generated_at");