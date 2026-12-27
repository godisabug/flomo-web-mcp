import { isUnsupportedNodeVersion, MINIMUM_NODE_VERSION } from "./nodeSupport.js";

if (isUnsupportedNodeVersion()) {
  console.error(
    `Node.js ${MINIMUM_NODE_VERSION} or newer required, found ${process.versions.node}. Upgrade Node.js before starting flomo-web-mcp. Versions through 0.2.3 cannot enforce read-only access.`,
  );
  process.exit(1);
}
