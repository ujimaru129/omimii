import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** Rebuilds the media-worker integration database from migrations + seed once per test run. */
export default function setup() {
  const script = fileURLToPath(new URL("../../../scripts/db-reset.sh", import.meta.url));
  execFileSync("bash", [script], { stdio: "inherit", env: { ...process.env, DB_NAME: "mimii_it_media" } });
}
