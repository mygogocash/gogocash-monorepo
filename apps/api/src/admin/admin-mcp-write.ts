import { SetMetadata } from '@nestjs/common';

/**
 * Marks a mutating admin handler as reachable from an MCP session when
 * ADMIN_MCP_WRITES_ENABLED is exact "true".
 *
 * An MCP access token can call any /admin route directly, so money-path and
 * IAM writes stay refused unless the handler opts in. Catalog tracking /
 * approve / top-brands are the only intended v1 allowlist.
 */
export const ADMIN_MCP_WRITE_KEY = 'admin_mcp_write';
export const ADMIN_MCP_READ_KEY = 'admin_mcp_read';

export const AdminMcpWrite = () => SetMetadata(ADMIN_MCP_WRITE_KEY, true);
export const AdminMcpRead = () => SetMetadata(ADMIN_MCP_READ_KEY, true);
