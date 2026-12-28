ALTER TABLE "personnel"."famille_agents"
ADD COLUMN "rang_conjoint" INTEGER,
ADD COLUMN "rang_enfant" INTEGER;

WITH conjoint_source_ranks AS (
  SELECT
    fa."id",
    fa."agent_matricule",
    substring(b."idp" FROM '(?i)CJT([0-9]{2})$')::INTEGER AS source_rank,
    c."created_at",
    c."id" AS conjoint_id
  FROM "personnel"."famille_agents" fa
  JOIN "personnel"."conjoints" c ON c."id" = fa."id"
  LEFT JOIN "pec"."beneficiaires" b ON b."id" = fa."id"
),
conjoint_ranked AS (
  SELECT
    "id",
    COALESCE(
      "source_rank",
      COALESCE(
        MAX("source_rank") OVER (PARTITION BY "agent_matricule"),
        0
      ) + ROW_NUMBER() OVER (
        PARTITION BY "agent_matricule"
        ORDER BY "created_at", "conjoint_id"
      )::INTEGER
    ) AS local_rank
  FROM conjoint_source_ranks
)
UPDATE "personnel"."famille_agents" fa
SET "rang_conjoint" = cr.local_rank
FROM conjoint_ranked cr
WHERE fa."id" = cr."id";

WITH enfant_source_ranks AS (
  SELECT
    fa."id",
    fa."agent_matricule",
    substring(b."idp" FROM '(?i)EFT([0-9]{2})$')::INTEGER AS source_rank,
    e."created_at",
    e."id" AS enfant_id
  FROM "personnel"."famille_agents" fa
  JOIN "personnel"."enfants" e ON e."id" = fa."id"
  LEFT JOIN "pec"."beneficiaires" b ON b."id" = fa."id"
),
enfant_ranked AS (
  SELECT
    "id",
    COALESCE(
      "source_rank",
      COALESCE(
        MAX("source_rank") OVER (PARTITION BY "agent_matricule"),
        0
      ) + ROW_NUMBER() OVER (
        PARTITION BY "agent_matricule"
        ORDER BY "created_at", "enfant_id"
      )::INTEGER
    ) AS local_rank
  FROM enfant_source_ranks
)
UPDATE "personnel"."famille_agents" fa
SET "rang_enfant" = er.local_rank
FROM enfant_ranked er
WHERE fa."id" = er."id";

CREATE UNIQUE INDEX "famille_agents_agent_matricule_rang_conjoint_key"
ON "personnel"."famille_agents"("agent_matricule", "rang_conjoint");

CREATE UNIQUE INDEX "famille_agents_agent_matricule_rang_enfant_key"
ON "personnel"."famille_agents"("agent_matricule", "rang_enfant");
