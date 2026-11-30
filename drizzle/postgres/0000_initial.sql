CREATE TABLE "chunks" (
	"id" text PRIMARY KEY NOT NULL,
	"ru" text NOT NULL,
	"en" text NOT NULL,
	"examples" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "progress" (
	"chunk_id" text PRIMARY KEY NOT NULL,
	"interval_ms" bigint NOT NULL,
	"next_review_at" bigint NOT NULL,
	"last_reviewed_at" bigint
);
--> statement-breakpoint
ALTER TABLE "progress" ADD CONSTRAINT "progress_chunk_id_chunks_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."chunks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "progress_next_review_at" ON "progress" USING btree ("next_review_at");