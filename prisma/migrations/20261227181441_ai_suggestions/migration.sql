-- CreateEnum
CREATE TYPE "suggestion_state" AS ENUM ('shown', 'applied', 'dismissed');

-- CreateTable
CREATE TABLE "ai_suggestions" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "state" "suggestion_state" NOT NULL DEFAULT 'shown',
    "title" TEXT NOT NULL,
    "quantity" DECIMAL(10,2),
    "unit" TEXT,
    "assignee_id" UUID,
    "candidate_name" TEXT,
    "item_id" UUID,
    "source_text" TEXT NOT NULL,
    "source_message_id" BIGINT,
    "requested_by_id" UUID NOT NULL,
    "model" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(3),

    CONSTRAINT "ai_suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_suggestions_batch_id_idx" ON "ai_suggestions"("batch_id");

-- CreateIndex
CREATE INDEX "ai_suggestions_event_id_idx" ON "ai_suggestions"("event_id");

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Закрываем от Data API Supabase, как и остальные таблицы.
ALTER TABLE "ai_suggestions" ENABLE ROW LEVEL SECURITY;
