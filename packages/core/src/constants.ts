export const PRODUCT_NAME = "RepoCrew";
// Published subpath action. Refs that still start with the OWNER/ placeholder
// are rejected so init cannot write a workflow that points at nothing.
export const ACTION_REF = "amin-ruhul/repocrew/packages/action@v1";
export const ACTION_REF_PLACEHOLDER = "OWNER/";
export const TRIGGER_PREFIX = "/crew";
export const STATUS_MARKER = "<!-- repocrew:v1 -->";
export const CONFIG_DIRECTORY = ".github/repocrew";
export const WORKFLOW_PATH = ".github/workflows/repocrew.yml";
export const VERSION = "0.1.0";
