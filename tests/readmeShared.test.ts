import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

// README sections marked `<!-- shared: ... -->` are kept identical in flomo-web-cli and
// flomo-web-mcp. If you change one, apply the same change in the other repository and
// update both fingerprints below.
const sharedFingerprints = {
  "README.md": "b89291cc27dd2e2aa011724af4b73b0639ae3799e1c09c6055361464d075d3fd",
  "README.en.md": "2bec2d480025f1531dc1767198aa9e3bd1c1ec5aa4639c3c758e05fde5d04e1c"
};

function sharedSections(readme: string): string[] {
  return [...readme.matchAll(/<!-- shared:.*?-->\n([\s\S]*?)<!-- \/shared -->/g)].map((match) => match[1] ?? "");
}

describe("README shared sections", () => {
  for (const [file, fingerprint] of Object.entries(sharedFingerprints)) {
    it(`keeps ${file} shared sections in sync with the sibling repository`, async () => {
      const sections = sharedSections(await readFile(file, "utf8"));

      expect(sections).toHaveLength(8);
      expect(createHash("sha256").update(sections.join("\n")).digest("hex")).toBe(fingerprint);
    });
  }
});
