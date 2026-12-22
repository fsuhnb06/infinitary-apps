import { readFileSync } from "node:fs";

/**
 * Why a run cannot go ahead under Node `version`, or undefined when it can.
 * The project's code needs the Node that `package.json` names in
 * `engines.node`, and pnpm runs a command under an older one all the same,
 * where a journey that imports the core fails to load with only a missing
 * export to say why. The field reads `>=` and a major version; another form
 * throws, so a floor this cannot read never passes it.
 */
export function nodeFloorRefusal(
  version: string = process.versions.node,
  manifest: string | URL = new URL("../package.json", import.meta.url),
): string | undefined {
  const { engines } = JSON.parse(readFileSync(manifest, "utf8")) as {
    engines?: { node?: string };
  };
  const floor = /^>=(\d+)$/.exec(engines?.node ?? "")?.[1];
  if (floor === undefined) {
    throw new Error(
      `engines.node in package.json reads "${engines?.node}"; the Node check reads only >= and a major version.`,
    );
  }
  if (Number(version.split(".")[0]) >= Number(floor)) return undefined;
  return `This project needs Node ${floor} or newer (engines.node in package.json); this run has Node ${version}.`;
}
