-- CreateTable
CREATE TABLE "media_favorites" (
    "user_id" UUID NOT NULL,
    "media_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_favorites_pkey" PRIMARY KEY ("user_id","media_id")
);

-- CreateIndex
CREATE INDEX "media_favorites_user_id_created_at_idx" ON "media_favorites"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "media_favorites_media_id_idx" ON "media_favorites"("media_id");

-- AddForeignKey
ALTER TABLE "media_favorites" ADD CONSTRAINT "media_favorites_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_favorites" ADD CONSTRAINT "media_favorites_media_id_fkey" FOREIGN KEY ("media_id") REFERENCES "media"("id") ON DELETE CASCADE ON UPDATE CASCADE;
