import metadata from "../package.json" with { type: "json" };

export interface PackageInfo {
  name: string;
  version: string;
}

export const packageInfo: PackageInfo = { name: metadata.name, version: metadata.version };
