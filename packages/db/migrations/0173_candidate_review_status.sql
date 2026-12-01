CREATE TABLE "candidate_status_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"candidate_id" uuid NOT NULL,
	"from_status" text NOT NULL,
	"to_status" text NOT NULL,
	"changed" boolean NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_name" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"verdict" text,
	"reason" text,
	"evidence_url" text,
	"job_title" text,
	"recorded_by" text NOT NULL,
	"event_key" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "review_status" text DEFAULT 'received' NOT NULL;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "review_status_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "review_hold_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "candidate_status_events" ADD CONSTRAINT "candidate_status_events_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_status_events" ADD CONSTRAINT "candidate_status_events_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "candidate_status_events_candidate_idx" ON "candidate_status_events" USING btree ("workspace_id","candidate_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_status_events_event_key_idx" ON "candidate_status_events" USING btree ("workspace_id","event_key") WHERE "candidate_status_events"."event_key" is not null;--> statement-breakpoint
CREATE INDEX "candidates_workspace_review_status_idx" ON "candidates" USING btree ("workspace_id","review_status");--> statement-breakpoint
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_review_status_check" CHECK ("candidates"."review_status" in ('received', 'ai_reviewed', 'pushed', 'george_reviewed', 'interviewer_reviewed', 'scheduling', 'interviewed', 'rejected', 'hired', 'hired_left', 'stale', 'on_hold'));