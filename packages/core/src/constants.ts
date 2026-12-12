export const PRODUCT_NAME = "RepoCrew";
// Replace OWNER with the GitHub account that publishes this repository, and
// push a matching v1 tag. Until then the CLI refuses to write a workflow that
// points at an action which does not exist.
export const ACTION_REF = "OWNER/repocrew/packages/action@v1";
export const ACTION_REF_PLACEHOLDER = "OWNER/";
export const TRIGGER_PREFIX = "/crew";
export const STATUS_MARKER = "<!-- repocrew:v1 -->";
export const CONFIG_DIRECTORY = ".github/repocrew";
export const WORKFLOW_PATH = ".github/workflows/repocrew.yml";
export const VERSION = "0.1.0";
