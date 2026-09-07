-- AlterTable
ALTER TABLE "users" ADD COLUMN     "sources_changed_at" TIMESTAMP(3);

-- AlterTable
-- Отметка состава, прочитанная Попыткой вместе с составом. Свежесть сверяет
-- значение со значением: две метки времени сравнивать нельзя, потому что
-- время правки ставится при UPDATE, а видимой правка становится при COMMIT.
ALTER TABLE "attempts" ADD COLUMN     "sources_changed_at" TIMESTAMP(3);
