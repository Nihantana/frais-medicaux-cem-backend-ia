ALTER TABLE "pec"."attestations"
ADD COLUMN "cree_par_id" INTEGER,
ADD COLUMN "decision_par" TEXT,
ADD COLUMN "decision_par_id" INTEGER,
ADD COLUMN "dt_decision" TIMESTAMP(3);

ALTER TABLE "pec"."attestations"
ADD CONSTRAINT "attestations_cree_par_id_fkey"
FOREIGN KEY ("cree_par_id") REFERENCES "utilisateur"."utilisateur"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "pec"."attestations"
ADD CONSTRAINT "attestations_decision_par_id_fkey"
FOREIGN KEY ("decision_par_id") REFERENCES "utilisateur"."utilisateur"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
