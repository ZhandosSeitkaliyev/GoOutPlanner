-- CreateEnum
CREATE TYPE "activity_type" AS ENUM ('astro', 'hike', 'fishing', 'camping', 'other');

-- CreateEnum
CREATE TYPE "event_status" AS ENUM ('active', 'archived');

-- CreateEnum
CREATE TYPE "participant_role" AS ENUM ('organizer', 'member');

-- CreateEnum
CREATE TYPE "item_status" AS ENUM ('needed', 'bought', 'packed', 'ready');

-- CreateEnum
CREATE TYPE "item_source" AS ENUM ('manual', 'chat', 'ai', 'personal_memory');

-- CreateEnum
CREATE TYPE "assignment_status" AS ENUM ('proposed', 'confirmed', 'declined');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "telegram_id" BIGINT NOT NULL,
    "username" TEXT,
    "first_name" TEXT NOT NULL,
    "last_name" TEXT,
    "language" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "events" (
    "id" UUID NOT NULL,
    "telegram_chat_id" BIGINT NOT NULL,
    "title" TEXT NOT NULL,
    "activity" "activity_type" NOT NULL DEFAULT 'other',
    "status" "event_status" NOT NULL DEFAULT 'active',
    "starts_at" TIMESTAMPTZ(3),
    "location" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "participants" (
    "event_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "participant_role" NOT NULL DEFAULT 'member',
    "joined_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "participants_pkey" PRIMARY KEY ("event_id","user_id")
);

-- CreateTable
CREATE TABLE "items" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT,
    "quantity" DECIMAL(10,2),
    "unit" TEXT,
    "status" "item_status" NOT NULL DEFAULT 'needed',
    "source" "item_source" NOT NULL DEFAULT 'manual',
    "source_text" TEXT,
    "source_message_id" BIGINT,
    "proposed_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assignments" (
    "id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "user_id" UUID,
    "candidate_name" TEXT,
    "proposed_by_id" UUID NOT NULL,
    "status" "assignment_status" NOT NULL DEFAULT 'proposed',
    "quantity" DECIMAL(10,2),
    "responded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" BIGSERIAL NOT NULL,
    "event_id" UUID,
    "actor_id" UUID,
    "entity" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_updates" (
    "update_id" BIGINT NOT NULL,
    "claimed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "processed_updates_pkey" PRIMARY KEY ("update_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_telegram_id_key" ON "users"("telegram_id");

-- CreateIndex
CREATE INDEX "events_telegram_chat_id_status_idx" ON "events"("telegram_chat_id", "status");

-- CreateIndex
CREATE INDEX "participants_user_id_idx" ON "participants"("user_id");

-- CreateIndex
CREATE INDEX "items_event_id_status_idx" ON "items"("event_id", "status");

-- CreateIndex
CREATE INDEX "assignments_user_id_status_idx" ON "assignments"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "assignments_item_id_user_id_key" ON "assignments"("item_id", "user_id");

-- CreateIndex
CREATE INDEX "audit_log_event_id_created_at_idx" ON "audit_log"("event_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_log_entity_entity_id_idx" ON "audit_log"("entity", "entity_id");

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "participants" ADD CONSTRAINT "participants_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "participants" ADD CONSTRAINT "participants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "items" ADD CONSTRAINT "items_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "items" ADD CONSTRAINT "items_proposed_by_id_fkey" FOREIGN KEY ("proposed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_proposed_by_id_fkey" FOREIGN KEY ("proposed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Ответственный: либо пользователь, либо хотя бы имя из переписки.
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_who_check"
  CHECK ("user_id" IS NOT NULL OR "candidate_name" IS NOT NULL);

-- «Руслан возьмёт» — кандидат. Подтвердить может только сам пользователь.
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_confirmed_by_user_check"
  CHECK ("status" <> 'confirmed' OR ("user_id" IS NOT NULL AND "responded_at" IS NOT NULL));

ALTER TABLE "assignments" ADD CONSTRAINT "assignments_quantity_check" CHECK ("quantity" > 0);
ALTER TABLE "items" ADD CONSTRAINT "items_quantity_check" CHECK ("quantity" > 0);

-- Supabase открывает схему public через свой Data API. RLS без политик закрывает
-- таблицы для него; бот подключается как владелец таблиц, на него RLS не действует.
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "participants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "assignments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "processed_updates" ENABLE ROW LEVEL SECURITY;
