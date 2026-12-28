-- CreateTable
CREATE TABLE "ai_usage" (
    "chat_id" BIGINT NOT NULL,
    "day" DATE NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("chat_id","day")
);

-- Закрываем от Data API Supabase, как и остальные таблицы.
ALTER TABLE "ai_usage" ENABLE ROW LEVEL SECURITY;
