-- AlterTable
ALTER TABLE "events" ADD COLUMN     "has_start_time" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reminders_muted" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "event_reminders" (
    "event_id" UUID NOT NULL,
    "days_before" INTEGER NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_reminders_pkey" PRIMARY KEY ("event_id","days_before")
);

-- AddForeignKey
ALTER TABLE "event_reminders" ADD CONSTRAINT "event_reminders_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Закрываем от Data API Supabase, как и остальные таблицы.
ALTER TABLE "event_reminders" ENABLE ROW LEVEL SECURITY;
