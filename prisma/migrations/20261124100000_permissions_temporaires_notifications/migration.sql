ALTER TABLE "utilisateur"."utilisateur_permission"
ADD COLUMN "accordee_par_id" INTEGER,
ADD COLUMN "expire_le" TIMESTAMP(3),
ADD COLUMN "expiration_notifiee_le" TIMESTAMP(3);

CREATE INDEX "utilisateur_permission_expire_le_expiration_notifiee_le_idx"
ON "utilisateur"."utilisateur_permission"("expire_le", "expiration_notifiee_le");

ALTER TABLE "utilisateur"."utilisateur_permission"
ADD CONSTRAINT "utilisateur_permission_accordee_par_id_fkey"
FOREIGN KEY ("accordee_par_id") REFERENCES "utilisateur"."utilisateur"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "utilisateur"."notification_systeme" (
    "id" SERIAL NOT NULL,
    "utilisateur_id" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "titre" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "lu_le" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notification_systeme_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "notification_systeme_utilisateur_id_lu_le_created_at_idx"
ON "utilisateur"."notification_systeme"("utilisateur_id", "lu_le", "created_at");

ALTER TABLE "utilisateur"."notification_systeme"
ADD CONSTRAINT "notification_systeme_utilisateur_id_fkey"
FOREIGN KEY ("utilisateur_id") REFERENCES "utilisateur"."utilisateur"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
