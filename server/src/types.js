// @ts-check
/**
 * JSDoc types for the Worker bindings this server uses (the subset it calls). Typedefs only.
 *
 * @typedef {Object} D1Result
 * @property {Record<string, any>[]} [results]
 * @property {boolean} success
 * @property {{ changes?: number, last_row_id?: number }} meta
 *
 * @typedef {Object} D1PreparedStatement
 * @property {(...values: unknown[]) => D1PreparedStatement} bind
 * @property {(column?: string) => Promise<any>} first
 * @property {() => Promise<D1Result>} all
 * @property {() => Promise<D1Result>} run
 *
 * @typedef {Object} D1Database
 * @property {(sql: string) => D1PreparedStatement} prepare
 * @property {(statements: D1PreparedStatement[]) => Promise<D1Result[]>} batch
 *
 * @typedef {Object} R2Object
 * @property {string} key
 * @property {number} size
 * @property {string} etag
 * @property {{ contentType?: string }} [httpMetadata]
 *
 * @typedef {R2Object & { body: ReadableStream, arrayBuffer(): Promise<ArrayBuffer>, text(): Promise<string> }} R2ObjectBody
 *
 * @typedef {Object} R2MultipartUpload
 * @property {string} key
 * @property {string} uploadId
 * @property {(n: number, body: ReadableStream|ArrayBuffer|Uint8Array|string) => Promise<{ partNumber: number, etag: string }>} uploadPart
 * @property {(parts: { partNumber: number, etag: string }[]) => Promise<R2Object>} complete
 * @property {() => Promise<void>} abort
 *
 * @typedef {Object} R2Bucket
 * @property {(key: string, options?: { range?: { offset: number, length: number } }) => Promise<R2ObjectBody|null>} get
 * @property {(key: string) => Promise<R2Object|null>} head
 * @property {(key: string, value: ArrayBuffer|Uint8Array|string|ReadableStream, options?: { httpMetadata?: { contentType?: string } }) => Promise<R2Object>} put
 * @property {(keys: string|string[]) => Promise<void>} delete
 * @property {(options?: { prefix?: string, cursor?: string, limit?: number }) => Promise<{ objects: R2Object[], truncated: boolean, cursor?: string }>} list
 * @property {(key: string, options?: { httpMetadata?: { contentType?: string } }) => Promise<R2MultipartUpload>} createMultipartUpload
 * @property {(key: string, uploadId: string) => R2MultipartUpload} resumeMultipartUpload
 *
 * @typedef {Object} RateLimit
 * @property {(o: { key: string }) => Promise<{ success: boolean }>} limit
 *
 * @typedef {Object} Ai
 * @property {(model: string, input: Record<string, unknown>) => Promise<any>} run
 *
 * @typedef {Object} Env
 * @property {D1Database} DB
 * @property {R2Bucket} BUCKET
 * @property {Ai} [AI]
 * @property {{ fetch: (r: Request) => Promise<Response> }} [ASSETS]
 * @property {RateLimit} RL_API
 * @property {RateLimit} RL_AUTH_FAIL
 * @property {RateLimit} RL_UNLOCK
 * @property {RateLimit} RL_UNLOCK_IP
 * @property {RateLimit} RL_PUBLIC
 * @property {string} [APP_VERSION]
 * @property {string} [MAX_TOTAL_BYTES]
 * @property {string} [MAX_VIDEO_BYTES]
 * @property {string} [AI_DAILY_SECONDS]
 * @property {string} [PASSWORD_ITERATIONS]
 * @property {string} [OWNER_KEY]
 * @property {string} [COOKIE_SECRET]
 * @property {string} [PASSWORD_PEPPER]
 *
 * @typedef {Object} Ctx
 * @property {(p: Promise<unknown>) => void} waitUntil
 *
 * @typedef {Object} RouteContext
 * @property {Request} request
 * @property {Env} env
 * @property {Ctx} ctx
 * @property {URL} url
 * @property {Record<string, string>} params
 * @property {number} now epoch ms for this request
 */
export {};
