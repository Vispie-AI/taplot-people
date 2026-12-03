CREATE TABLE "candidate_boss_provenance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"candidate_id" uuid NOT NULL,
	"boss_channel" text NOT NULL,
	"boss_account_label" text NOT NULL,
	"recruiter_salutation" text,
	"machine" text,
	"ingest_path" text,
	"contact_direction" text DEFAULT 'unknown' NOT NULL,
	"greeted_at" timestamp with time zone,
	"greet_event_key" text,
	"boss_position" text,
	"boss_candidate_id" text,
	"boss_candidate_url" text,
	"resume_received_at" timestamp with time zone,
	"source_record_id" text,
	"source_email_message_id" text,
	"raw_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_boss_provenance_contact_direction_check" CHECK ("candidate_boss_provenance"."contact_direction" in ('outbound', 'inbound', 'exposure_card', 'unknown'))
);
--> statement-breakpoint
ALTER TABLE "candidate_boss_provenance" ADD CONSTRAINT "candidate_boss_provenance_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_boss_provenance" ADD CONSTRAINT "candidate_boss_provenance_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_boss_provenance_workspace_candidate_idx" ON "candidate_boss_provenance" USING btree ("workspace_id","candidate_id");--> statement-breakpoint
CREATE INDEX "candidate_boss_provenance_workspace_channel_idx" ON "candidate_boss_provenance" USING btree ("workspace_id","boss_channel");--> statement-breakpoint
CREATE INDEX "candidate_boss_provenance_workspace_greeted_idx" ON "candidate_boss_provenance" USING btree ("workspace_id","greeted_at");--> statement-breakpoint
CREATE INDEX "candidate_boss_provenance_candidate_idx" ON "candidate_boss_provenance" USING btree ("candidate_id");