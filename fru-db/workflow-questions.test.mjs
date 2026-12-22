// Runs the shipped open cases question on a real PostgreSQL, with made-up rows in only the tables and columns it reads.
// Needs DATABASE_URL for a disposable database without these tables. Everything is rolled back. PSQL can name another psql command.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { reportingTemplates } from "../src/fru-query/reporting-templates.mjs";

const rows = `
CREATE TABLE public.companies (company_id text, made_up boolean, copied_at timestamptz);
CREATE TABLE public.person_links (company_id text, login text, person_id text);
CREATE TABLE public.person_cases (company_id text, person_id text, workflow_id text);
CREATE TABLE public.workflows (company_id text, workflow_id text, name text, kind text, status text, started_at timestamptz);
CREATE TABLE public.steps (company_id text, step_id text, workflow_id text, name text, step_number int, status text, started_at timestamptz);
CREATE TABLE public.step_assignments (company_id text, step_id text, assignee text, team_id text, status text);
CREATE TABLE public.people (company_id text, person_id text, name text);
CREATE TABLE public.teams (company_id text, team_id text, name text);
INSERT INTO companies VALUES ('north', true, now()), ('south', true, now());
INSERT INTO person_links VALUES ('north', 'user:sara', 'p1'), ('south', 'user:kiran', 'p1');
INSERT INTO workflows SELECT c, id, id, 'Purchase', 'running', now() - n * interval '1 day' FROM (VALUES ('north', 'same name', 5), ('north', 'twice', 4), ('north', 'teams', 3), ('north', 'nobody', 2), ('south', 'theirs', 1)) v(c, id, n);
INSERT INTO person_cases SELECT company_id, 'p1', workflow_id FROM workflows;
INSERT INTO steps SELECT company_id, 's ' || workflow_id, workflow_id, 'Approve', 1, 'waiting', now() FROM workflows;
INSERT INTO people VALUES ('north', 'p2', 'Asha Rao'), ('north', 'p3', 'Asha Rao'), ('north', 'p4', 'Dev Shah'), ('south', 'p2', 'Kiran Das');
INSERT INTO teams VALUES ('north', 't1', 'Finance'), ('north', 't2', 'Finance');
INSERT INTO step_assignments VALUES
  ('north', 's same name', 'p2', NULL, 'waiting'), ('north', 's same name', 'p3', NULL, 'waiting'), ('north', 's same name', 'p4', NULL, 'finished'),
  ('north', 's twice', 'p2', NULL, 'waiting'), ('north', 's twice', 'p2', NULL, 'waiting'), ('north', 's twice', 'p4', NULL, 'waiting'),
  ('north', 's teams', NULL, 't1', 'waiting'), ('north', 's teams', NULL, 't2', 'waiting'), ('north', 's teams', NULL, 't2', 'waiting'),
  ('south', 's theirs', 'p2', NULL, 'waiting');`;

test("open cases list each person and team once, told apart by id", () => {
  assert.ok(process.env.DATABASE_URL, "Set DATABASE_URL to a disposable database");
  const { sql } = reportingTemplates.find(({ id }) => id === "workflow-open-cases");
  const [command, ...args] = (process.env.PSQL ?? "psql").split(" ");
  const input = `BEGIN;${rows}
PREPARE question (text, text) AS SELECT json_object_agg(case_id, waiting_for) FROM (${sql}) q;
EXECUTE question ('north', 'user:sara'); EXECUTE question ('south', 'user:kiran'); EXECUTE question ('south', 'user:sara');
ROLLBACK;`;
  const run = spawnSync(command, [...args, process.env.DATABASE_URL, "-XqAt", "-v", "ON_ERROR_STOP=1", "-f", "-"], { input, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr || String(run.error));
  const [north, south, stranger] = run.stdout.replace(/\r/g, "").split("\n");
  assert.deepEqual(JSON.parse(north), {
    "same name": "Asha Rao, Asha Rao",
    twice: "Asha Rao, Dev Shah",
    teams: "Finance, Finance",
    nobody: null,
  });
  assert.deepEqual(JSON.parse(south), { theirs: "Kiran Das" });
  assert.equal(stranger, "");
});
