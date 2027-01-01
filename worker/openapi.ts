// OpenAPI 3.1 description of the /v1 REST API, served at GET /v1/openapi.json.
// Every /v1 route registered on the Hono app must be documented here, and nothing else may be
// (test/openapi.test.mjs checks both directions). Field limits, enums and status codes mirror the
// handlers in worker/routes/*.ts, worker/webhooks.ts and worker/oauth.ts, so change them together.

import { LANGUAGES } from "../public/js/languages.js";
import { COMMENT_MAX_LENGTH, MAX_ANSWERS } from "./comments.ts";
import { VERSIONS_KEPT, VERSION_DAYS } from "./delivery/clean.ts";
import { MAX_BYTES, ROWS_A_DAY } from "./delivery/publish.ts";
import { QA_CODES } from "./findings.ts";
import { TAGS_PER_KEY, TAGS_PER_PROJECT, TAG_MAX_LENGTH } from "./key-tags.ts";
import { FORMAT_IDS } from "./formats/index.ts";
import { COMMENTS_A_DAY } from "./limits.ts";
import { MAX_MENTIONS } from "./mentions.ts";
import { TEXTS_AT_ONCE } from "./operations.ts";
import { PERMISSIONS, type Permission } from "./permissions.ts";
import { DEFAULT_SEVERITIES } from "./qa.ts";
import { DELIVERIES_MAX, DELIVERY_FORMATS } from "./routes/deliveries.ts";
import { GLOSSARY_MAX_CHANGES, GLOSSARY_MAX_ENTRIES, NOTE_MAX_LENGTH, TERM_MAX_LENGTH } from "./routes/glossary.ts";
import { ABOUT_MAX_LENGTH } from "./routes/projects.ts";
import { SITES_MAX } from "./routes/sites.ts";
import { MODEL } from "./translate.ts";
import { VERSION } from "./util.ts";

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

type Tag =
  | "Health"
  | "Auth"
  | "Tokens"
  | "Projects"
  | "API keys"
  | "Languages"
  | "Glossary"
  | "Keys"
  | "Tags"
  | "Bulk actions"
  | "Trash"
  | "Translations"
  | "QA checks"
  | "Translation memory"
  | "Comments"
  | "Notifications"
  | "Import and export"
  | "Machine translation"
  | "Screenshots"
  | "Deliveries"
  | "Sites"
  | "Webhooks"
  | "OAuth"
  | "Team"
  | "Billing";

type Scope = "read" | "write" | "translate";

type SchemaName =
  | "Error"
  | "Ok"
  | "Health"
  | "OpenApiDocument"
  | "User"
  | "UserProfile"
  | "AuthConfig"
  | "SignupRequest"
  | "LoginRequest"
  | "PasswordForgotRequest"
  | "PasswordResetRequest"
  | "AccountDeleteRequest"
  | "AuthSession"
  | "NewSession"
  | "LoginCodeRequest"
  | "LoginCodeSent"
  | "LoginCodeVerifyRequest"
  | "ProviderId"
  | "ProviderGrant"
  | "ConnectedAccount"
  | "SignInMethods"
  | "DeviceLoginStartRequest"
  | "DeviceLoginStarted"
  | "DeviceLoginTokenRequest"
  | "DeviceLoginPending"
  | "DeviceLoginApproved"
  | "DeviceLogin"
  | "DeviceLoginDecision"
  | "Token"
  | "TokenCreateRequest"
  | "TokenCreated"
  | "ProjectSummary"
  | "ProjectRole"
  | "Permission"
  | "ProjectGrant"
  | "ProjectGrantRequest"
  | "ProjectRef"
  | "ProjectCreateRequest"
  | "ProjectCreated"
  | "Project"
  | "ProjectAccess"
  | "ProjectUpdateRequest"
  | "Stats"
  | "LanguageStats"
  | "Scope"
  | "ApiKey"
  | "ApiKeyCreateRequest"
  | "ApiKeyCreated"
  | "LanguageTag"
  | "LanguageSummary"
  | "Language"
  | "LanguageCreateRequest"
  | "LanguageCreated"
  | "LanguageUpdateRequest"
  | "Glossary"
  | "GlossaryEntry"
  | "GlossaryChange"
  | "GlossaryUpdateRequest"
  | "KeyName"
  | "Namespace"
  | "Key"
  | "KeyPage"
  | "KeyCreateRequest"
  | "KeyCreated"
  | "KeyUpdateRequest"
  | "KeyDeleted"
  | "KeysDeleteRequest"
  | "KeysDeleted"
  | "KeyReference"
  | "TagName"
  | "TagCount"
  | "TagRenameRequest"
  | "TagRemoved"
  | "KeyFilter"
  | "BulkRequest"
  | "BulkResult"
  | "SkippedKey"
  | "DoneBy"
  | "Operation"
  | "UndoRequest"
  | "UndoResult"
  | "RestoredKey"
  | "TrashedKey"
  | "TrashPage"
  | "RestoreRequest"
  | "RestoreResult"
  | "TrashDeleteRequest"
  | "TrashDeleted"
  | "TranslationState"
  | "Translation"
  | "TranslationPage"
  | "MatrixCell"
  | "MatrixRow"
  | "TranslationMatrix"
  | "TranslationUpsertRequest"
  | "TranslationUpsertResult"
  | "TranslationBatchItem"
  | "TranslationBatchRequest"
  | "TranslationBatchResult"
  | "ReviewRequest"
  | "ReviewResult"
  | "HistoryEntry"
  | "QACode"
  | "QASeverity"
  | "QASeverities"
  | "QASeverityChanges"
  | "QAIssue"
  | "QAKeyReport"
  | "QAReport"
  | "QAIgnoreRequest"
  | "QAIgnored"
  | "QAReadRequest"
  | "QAReadResult"
  | "QAReadCost"
  | "ReadingContext"
  | "MemoryMatch"
  | "MemoryEntry"
  | "MemoryPage"
  | "MemoryImportRequest"
  | "MemoryImportResult"
  | "MemoryDeleteRequest"
  | "MemoryDeleted"
  | "Mention"
  | "Comment"
  | "CommentThread"
  | "CommentPage"
  | "CommentRequest"
  | "CommentWritten"
  | "CommentUpdateRequest"
  | "CommentUpdated"
  | "CommentDeleted"
  | "CommentNotification"
  | "StringsNotification"
  | "InviteNotification"
  | "NotificationPage"
  | "NotificationsReadRequest"
  | "NotificationSettings"
  | "NotificationSettingsRequest"
  | "Delivery"
  | "DeliveryCreateRequest"
  | "DeliveryUpdateRequest"
  | "DeliveryVersion"
  | "Site"
  | "SiteRequest"
  | "EditRequest"
  | "EditStrings"
  | "FileFormat"
  | "ImportRequest"
  | "ImportResult"
  | "FileLanguages"
  | "FileContents"
  | "LeftOut"
  | "ExportRequest"
  | "ExportResult"
  | "TranslateRequest"
  | "TranslateResult"
  | "Screenshot"
  | "ScreenshotCreated"
  | "WebhookEvent"
  | "Webhook"
  | "WebhookCreateRequest"
  | "WebhookCreated"
  | "WebhookUpdateRequest"
  | "WebhookDelivery"
  | "WebhookTestResult"
  | "WebhookPayload"
  | "OAuthClient"
  | "OAuthRequest"
  | "OAuthRedirect"
  | "OAuthGrant"
  | "TeamSeats"
  | "TeamMember"
  | "TeamInvite"
  | "Team"
  | "TeamInviteRequest"
  | "TeamInviteUpdateRequest"
  | "TeamMemberUpdateRequest"
  | "ReceivedInvite"
  | "InviteAcceptRequest"
  | "InviteAccepted"
  | "ProjectMember"
  | "ProjectMemberRequest"
  | "PlanId"
  | "PlanLimits"
  | "Price"
  | "BillingPlan"
  | "CreditPack"
  | "BillingCatalog"
  | "BillingSubscription"
  | "BillingAccount"
  | "BillingSeats"
  | "SeatsUpdateRequest"
  | "SeatsUpdated"
  | "CheckoutRequest"
  | "CheckoutResult"
  | "BillingPortal"
  | "PolarWebhookEvent";

type ParameterName =
  | "ProjectSlug"
  | "KeyPath"
  | "LanguageTagPath"
  | "TagPath"
  | "OperationId"
  | "TokenId"
  | "ApiKeyId"
  | "ScreenshotId"
  | "WebhookId"
  | "OAuthRequestId"
  | "OAuthGrantId"
  | "DeviceUserCode"
  | "ProviderPath"
  | "InviteId"
  | "MemberUserId"
  | "CommentId"
  | "DeliveryId"
  | "LanguageQuery"
  | "NamespaceFilter"
  | "NamespaceSelector"
  | "KeySearch"
  | "TextSearch"
  | "Limit"
  | "Cursor"
  | "MissingOnly"
  | "TagFilter"
  | "StateFilter"
  | "CommentsFilter"
  | "WithIssues"
  | "WithIgnored"
  | "FindingsFilter"
  | "CodesFilter";

type ResponseName =
  | "Ok"
  | "BadRequest"
  | "Unauthorized"
  | "Forbidden"
  | "NotFound"
  | "Conflict"
  | "TooLarge"
  | "TooManyRequests"
  | "CaptchaFailed"
  | "SignupUnavailable"
  | "ReadOnlyInstance"
  | "DeviceLoginExpired"
  | "DeviceLoginDenied"
  | "AccountDeleteForbidden"
  | "PasswordResetExpired"
  | "PasswordResetUnavailable"
  | "LoginCodeRefused"
  | "LoginCodeExpired"
  | "LoginCodeUnavailable"
  | "AccessQuestion"
  | "ProviderRefused"
  | "ProviderExpired"
  | "ProviderUnavailable"
  | "AccountExists"
  | "ConnectConflict"
  | "DatabaseUnavailable"
  | "Overloaded"
  | "StorageUnavailable"
  | "MachineTranslationFailed"
  | "MachineTranslationUnavailable"
  | "PlanLimit"
  | "BillingDisabled"
  | "BillingUnavailable"
  | "SeatsConflict"
  | "CheckoutConflict"
  | "WebhookSignatureInvalid";

type ErrorStatus = 400 | 401 | 402 | 403 | 404 | 409 | 413 | 429;

const ERROR_RESPONSES: Record<ErrorStatus, ResponseName> = {
  400: "BadRequest",
  402: "PlanLimit",
  401: "Unauthorized",
  403: "Forbidden",
  404: "NotFound",
  409: "Conflict",
  413: "TooLarge",
  429: "TooManyRequests",
};

// ---------- helpers ----------

const text = (...sentences: string[]): string => sentences.join(" ");
const schemaRef = (name: SchemaName): JsonObject => ({ $ref: `#/components/schemas/${name}` });
const parameterRef = (name: ParameterName): JsonObject => ({ $ref: `#/components/parameters/${name}` });
const responseRef = (name: ResponseName): JsonObject => ({ $ref: `#/components/responses/${name}` });
const nullable = (schema: JsonObject): JsonObject => ({ anyOf: [schema, { type: "null" }] });
const arrayOf = (items: JsonObject): JsonObject => ({ type: "array", items });
const listOf = (name: SchemaName): JsonObject => ({
  type: "object",
  required: ["data"],
  properties: { data: arrayOf(schemaRef(name)) },
});

type Example = { summary: string; value: Json };

function jsonBody(name: SchemaName, example: Json, required = true): JsonObject {
  return { required, content: { "application/json": { schema: schemaRef(name), example } } };
}

function jsonBodyExamples(name: SchemaName, examples: { [id: string]: Example }): JsonObject {
  return { required: true, content: { "application/json": { schema: schemaRef(name), examples } } };
}

function jsonResponse(description: string, schema: JsonObject, example: Json): JsonObject {
  return { description, content: { "application/json": { schema, example } } };
}

// Who may call an operation. "project" operations accept the user PAT of the owner or of an active
// member of the owner's team, or a project API key of the same project holding every listed scope
// (an empty list means any key of the project).
// `insider`: a key that only reads is refused, as every visitor of a public page may have it.
type Access = { kind: "public" } | { kind: "user" } | { kind: "project"; scopes: Scope[]; insider?: boolean };

const PUBLIC: Access = { kind: "public" };
const USER_ONLY: Access = { kind: "user" };
const projectKey = (...scopes: Scope[]): Access => ({ kind: "project", scopes });
const INSIDER: Access = { kind: "project", scopes: ["read"], insider: true };

function accessNote(access: Access): string {
  if (access.kind === "public") return "Credentials: none, this operation is public.";
  if (access.kind === "user") return "Credentials: user PAT only; a project API key gets 401.";
  const user = "user PAT of the project's owner or of an active member of its team";
  if (access.scopes.length === 0) {
    return `Credentials: ${user}, or any project API key of this project (no scope needed).`;
  }
  if (access.insider) {
    return `Credentials: ${user}, or a project API key of this project with the \`read\` scope and one more: a key that only reads may stand in a public page, and gets 403.`;
  }
  const names = access.scopes.map((s) => `\`${s}\``).join(" and ");
  const plural = access.scopes.length > 1 ? "scopes" : "scope";
  return `Credentials: ${user}, or a project API key of this project with the ${names} ${plural}.`;
}

// What somebody who is not the owner has to be allowed in the project, where viewing it is not enough.
const rightNote = (right: Permission | undefined): string =>
  right === "view" ? " Right: viewing the project is enough, unless it says otherwise above." : right ? ` Right: \`${right}\` or more, unless it says otherwise above; without it the answer is 403.` : "";

type OperationSpec = {
  operationId: string;
  tag: Tag;
  summary: string;
  description: string;
  access: Access;
  // the least right it takes in the project (worker/permissions.ts); none for what only reads, where viewing is enough
  right?: Permission;
  parameters?: JsonObject[];
  requestBody?: JsonObject;
  // success responses keyed by status code
  responses: JsonObject;
  // shared error responses; 401 (any credentialed operation), 403 (project API key operations) and
  // 429 (every operation is rate limited) are added automatically
  errors?: ErrorStatus[];
  // operation-specific failures such as 502 and 503
  extraResponses?: JsonObject;
};

function operation(spec: OperationSpec): JsonObject {
  const out: JsonObject = {
    operationId: spec.operationId,
    tags: [spec.tag],
    summary: spec.summary,
    description: `${spec.description}\n\n${accessNote(spec.access)}${rightNote(spec.right)}`,
  };
  if (spec.access.kind === "public") out.security = [];
  out["x-credentials"] =
    spec.access.kind === "public" ? [] : spec.access.kind === "user" ? ["user_pat"] : ["user_pat", "project_api_key"];
  if (spec.access.kind === "project") out["x-required-scope"] = spec.access.scopes;
  if (spec.right) out["x-required-permission"] = spec.right;
  if (spec.parameters) out.parameters = spec.parameters;
  if (spec.requestBody) out.requestBody = spec.requestBody;

  const statuses = new Set<ErrorStatus>(spec.errors ?? []);
  if (spec.access.kind !== "public") statuses.add(401);
  if (spec.access.kind === "project") statuses.add(403);
  statuses.add(429);
  const responses: JsonObject = { ...spec.responses };
  for (const status of [...statuses].sort((a, b) => a - b)) {
    responses[String(status)] = responseRef(ERROR_RESPONSES[status]);
  }
  out.responses = { ...responses, ...(spec.extraResponses ?? {}) };
  return out;
}

// ---------- shared values ----------

const SLUG_PATTERN = "^[a-z0-9]([a-z0-9-]*[a-z0-9])?$";
const LANGUAGE_TAG_PATTERN = "^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$";
const PAT_PATTERN = "^ldk_pat_[0-9a-f]{48}$";
const PROJECT_KEY_PATTERN = "^ldk_prj_[0-9a-f]{48}$";
const SCREENSHOT_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;

const UUID: JsonObject = { type: "string", format: "uuid" };
const TIMESTAMP: JsonObject = { type: "string", format: "date-time" };
const NULLABLE_TIMESTAMP: JsonObject = { type: ["string", "null"], format: "date-time" };
const FLAG: JsonObject = { type: "integer", enum: [0, 1] };
const COUNT: JsonObject = { type: "integer", minimum: 0 };
const NULLABLE_COUNT: JsonObject = { type: ["integer", "null"], minimum: 0 };
// how a plan is paid
const NULLABLE_INTERVAL: JsonObject = { type: ["string", "null"], enum: ["month", "year", null] };
// Who created a project API key or a webhook, and whether it is paused because that person has no
// access to the project now (worker/core.ts, creatorAccess).
const CREATED_BY: JsonObject = {
  ...nullable({ type: "object", required: ["id", "name"], properties: { id: UUID, name: { type: "string" } } }),
  description: text(
    "The member of the owner's team who created it; null when the owner did, or when it is older than",
    "creators being recorded. Once that person has deleted their account, the name is Deleted account.",
  ),
};
const pausedProperty = (what: string, effect: string): JsonObject => ({
  type: "boolean",
  description: text(
    `true while the member who created the ${what} has no access to the project: they were removed from it or`,
    `from the team, they left, or their seat is suspended. ${effect} Nothing is deleted; it works again once`,
    "they have access again. Always false for one the owner created.",
  ),
});
const BINARY: JsonObject = { type: "string", format: "binary" };
const OK_TRUE: JsonObject = { type: "boolean", const: true };
const PROJECT_NAME: JsonObject = {
  type: "object",
  required: ["slug", "name"],
  properties: { slug: { type: "string" }, name: { type: "string" } },
};
// what a right is held to, as the answers show it
const RIGHT_LANGUAGES: JsonObject = {
  type: ["array", "null"],
  items: { type: "string" },
  description: text(
    "The languages that translate, review and edit hold for when texts are written, as the project spells them;",
    "null for every language, also one that is added later. Always null with view and manage.",
  ),
};
const REQUEST_LANGUAGES: JsonObject = {
  ...nullable({ ...arrayOf(schemaRef("LanguageTag")), minItems: 1 }),
  description: text(
    "The languages that translate, review or edit holds for; each must be a language of the project. Left out or",
    "null for every language. With view and manage it is refused (400).",
  ),
};
const TAG_LIST: JsonObject = { ...arrayOf({ type: "string" }), description: "The tags of the key, by name." };
const TAGS_FIELD: JsonObject = { ...arrayOf(schemaRef("TagName")), maxItems: TAGS_PER_KEY };
const MAX_LENGTH: JsonObject = {
  type: ["integer", "null"],
  minimum: 1,
  maximum: 100000,
  description: "The most characters a text of this key may have, for a place with little room; the check too_long reports longer ones. null for no limit.",
};
const LANGUAGE_NOTE: JsonObject = { type: "string", description: "What a translator into this language has to know. Machine translation reads it. Empty when there is none." };
const LANGUAGE_CHECKS: JsonObject = { $ref: "#/components/schemas/QASeverities", description: "The checks that have a severity of their own in this language, by their code; the others go by the project." };
const ISSUES: JsonObject = { ...arrayOf(schemaRef("QAIssue")), description: "With checks=1: what the checks find in this text. Empty where they find nothing, and where there is no text." };
const OPEN_THREADS = "Open threads of comments";
const COMMENTED: JsonObject = { type: "string", description: "Only keys with an open thread of comments, as in the comments parameter of the lists.", enum: ["open"] };
const NEXT_CURSOR: JsonObject = { type: ["string", "null"], description: "Cursor for the next page; null on the last page." };
const USER_CODE_LETTERS = "[BCDFGHJKLMNPQRSTVWXZ]";

// example values (all fictional)
const T1 = "2026-12-19T06:15:00.000Z";
const EXAMPLE_METHODS = {
  email: "ana@example.com",
  password: true,
  email_code: true,
  providers: [{ provider: "github", label: "ana-dev", connected_at: T1 }],
  can_connect: true,
};
const T2 = "2026-12-19T06:20:00.000Z";
const T3 = "2026-12-19T06:25:00.000Z";
const USER_ID = "3b1f6f2e-5c1a-4f7e-9d2b-8a6c4e0f1a23";
const TOKEN_ID = "9c2d7e41-0b6a-4c3e-8f15-2d4a6b8c0e17";
const PROJECT_ID = "5e8a1c3d-7f2b-4d6e-a0c9-1b3d5f7e9a20";
const LANGUAGE_ID = "7d3e5f1a-9b2c-4e6d-8f0a-3c5e7a9b1d42";
const KEY_ID = "0a4c6e8f-2b1d-4f3a-9c5e-7d9b1f3a5c71";
const KEY_ID_2 = "1b5d7f9a-3c2e-4a4b-8d6f-8e0a2c4b6d82";
const KEY_ID_2_CURSOR = "MWI1ZDdmOWEtM2MyZS00YTRiLThkNmYtOGUwYTJjNGI2ZDgy";
const API_KEY_ID = "2c6e8a0b-4d3f-4b5c-9e7a-9f1b3d5c7e93";
const SCREENSHOT_ID = "4e8a0c2d-6f5b-4d7e-8b9c-1a3d5f7e9b04";
const WEBHOOK_ID = "6a0c2e4f-8b7d-4f9a-9d1e-3c5f7b9d1f15";
const DELIVERY_ID = "8c2e4a6b-0d9f-4b1c-8f3a-5e7b9d1f3b26";
const OAUTH_REQUEST_ID = "9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a3928";
const GRANT_ID = "a1c3e5f7-2b4d-4f6a-8c0e-6d8f0b2d4f37";
const EXAMPLE_PAT = "ldk_pat_0123456789abcdef0123456789abcdef0123456789abcdef";
const EXAMPLE_PROJECT_KEY = "ldk_prj_0123456789abcdef0123456789abcdef0123456789abcdef";
const EXAMPLE_DEVICE_CODE = "ldk_dev_89abcdef0123456789abcdef0123456789abcdef01234567";
const EXAMPLE_CLIENT_ID = "https://agent.example.com/oauth/client.json";
const POLAR_PRODUCT_ID = "5f2e9c1a-8b3d-4e6f-9a0c-2d4f6b8e1c35";
const INVITE_ID = "b2d4f6a8-3c5e-4a7b-9d1f-7e9a1c3e5b48";
const INVITE_TOKEN = "Zk3tQ8vYw1Hn6RbXc2LmP9sJd4GfA7eUo5KiT0yNqWz";
const RESET_TOKEN = "Hq7wE2rT9yU4iO1pA6sD3fG8hJ5kL0zXcV2bN7mQwEr";
const UNSUBSCRIBE_TOKEN = "Lm4vB8nX2cZ7qW1eR5tY9uI3oP6aS0dF";
const MEMORY_ID = "e6f8a0b2-4c5d-4e7f-9a1b-2c3d4e5f6a79";
const EXAMPLE_TMX = `<?xml version="1.0" encoding="UTF-8"?>
<tmx version="1.4">
  <header creationtool="old-tool" creationtoolversion="1" segtype="block" o-tmf="old-tool" adminlang="en" srclang="en" datatype="plaintext"/>
  <body>
    <tu>
      <tuv xml:lang="en"><seg>Find your buses</seg></tuv>
      <tuv xml:lang="vi"><seg>Tìm xe buýt của bạn</seg></tuv>
    </tu>
  </body>
</tmx>`;
const OPERATION_ID = "d5e7f9a1-3b4c-4d6e-8f0a-1b2c3d4e5f68";
const STRINGS_ID = "19cbd3e5-7f80-4b1c-8d4e-5f6a7b8c9d0e";
const STRINGS_KEY = "6JkVt3Yc0wQnE5sLr8BzXg";
const MEMBER_ID = "c3e5a7b9-4d6f-4b8c-8e2a-8f0b2d4f6c59";

const COMMENT_ID = "f7a9b1c3-5d6e-4f8a-9b2c-3d4e5f6a7b8c";
const COMMENT_ID_2 = "08bac2d4-6e7f-4a9b-8c3d-4e5f6a7b8c9d";
const EXAMPLE_COMMENT: JsonObject = {
  id: COMMENT_ID,
  by: { type: "user", name: "Ben" },
  yours: false,
  text: "@Ana, is this a verb?",
  mentions: [{ user_id: USER_ID, name: "Ana", start: 0, end: 4 }],
  created_at: T1,
  edited_at: null,
};
const EXAMPLE_THREAD: JsonObject = {
  id: COMMENT_ID,
  namespace: "default",
  key: "home.start",
  language: "vi",
  resolved_at: null,
  resolved_by: null,
  comments: [EXAMPLE_COMMENT, { id: COMMENT_ID_2, by: { type: "user", name: "Ana" }, yours: true, text: "Yes, it is on a button.", mentions: [], created_at: T2, edited_at: null }],
};

const EXAMPLE_DELIVERY: JsonObject = {
  id: STRINGS_ID,
  name: "Website",
  url: `https://cdn.locodeck.app/p/${STRINGS_KEY}`,
  format: "json",
  extension: "json",
  languages: null,
  namespaces: null,
  tag: null,
  state: "translated,reviewed",
  automatic: true,
  version: 12,
  live_version: 12,
  held: false,
  pending: false,
  waits_until: null,
  published_at: T2,
  files: 4,
  strings: 180,
  bytes: 9120,
  missing_strings: 0,
  missing: [],
  error: null,
  created_at: T1,
};

const DEMO_GRANT: JsonObject = { slug: "demo-app", name: "Demo App", permission: "translate", languages: ["vi"] };
const EXAMPLE_USER: JsonObject = { id: USER_ID, email: "ana@example.com", name: "Ana" };
const EXAMPLE_IMPORT_RESULT: JsonObject = {
  language: "vi",
  namespace: "default",
  total_entries: 3,
  created_keys: 1,
  inserted: 1,
  updated: 1,
  unchanged: 1,
};
const EXAMPLE_GLOSSARY: JsonObject = {
  data: [
    {
      id: "0b0f3a52-6d0c-4a57-9a43-2b8f4f1f7c10",
      term: "Night Pass",
      note: "",
      keep: true,
      translations: {},
      updated_at: T2,
    },
    {
      id: "5d1c8a2e-93a5-4f0b-8a0e-7d1b6c2f9e44",
      term: "stop",
      note: "where a bus halts",
      keep: false,
      translations: { vi: "trạm" },
      updated_at: T2,
    },
  ],
  limit: GLOSSARY_MAX_ENTRIES,
};
const ANDROID_FILE = (text: string) => `<resources>\n    <!-- on the first screen -->\n    <string name="start">${text}</string>\n</resources>\n`;
const EXAMPLE_TRANSLATE_RESULT: JsonObject = {
  language: "vi",
  namespace: "default",
  translated: 2,
  from_memory: 0,
  failed_keys: [],
  deferred_keys: [],
  remaining_missing: 0,
  operation: OPERATION_ID,
  mt_quota: { limit: 3000000, used: 1842, resets_at: "2026-12-20T00:00:00.000Z" },
  credits: { plan: 94, purchased: 5000, period_end: "2027-01-01T00:00:00.000Z" },
};

// ---------- tags ----------

const tags: Json[] = [
  { name: "Health", description: "Service status and this machine-readable API description." },
  {
    name: "Auth",
    description: text(
      "Accounts: sign up, log in, log out, reset a lost password, read the current user and delete the account.",
      "A CLI or an AI agent can also get a project API key by a sign-in that the project's owner approves in the",
      "browser.",
    ),
  },
  { name: "Tokens", description: "User personal access tokens (PATs) for scripts, CI and agents that act as the user." },
  { name: "Projects", description: "Projects, their settings and translation progress." },
  { name: "API keys", description: "Project API keys: credentials bound to one project and limited by scopes." },
  { name: "Languages", description: "Languages of a project. One of them is the base (source) language." },
  { name: "Glossary", description: "Words that are translated one way everywhere, or never. Machine translation follows them." },
  { name: "Keys", description: "Translation keys, addressed by name and namespace." },
  { name: "Tags", description: "Tags put keys into groups across namespaces, such as those of a release. Lists and exports filter by them." },
  {
    name: "Bulk actions",
    description: text(
      "One action on many keys: those a request names, or everything a filter finds. It can be taken back for 24",
      "hours. See Many keys at once in the API description.",
    ),
  },
  { name: "Trash", description: "Deleted keys stay in the trash for 30 days with everything they had, and can be brought back." },
  {
    name: "Translations",
    description: "Read and write translations, review them and inspect their history.",
  },
  {
    name: "QA checks",
    description: text(
      "What is wrong with a text, or may be: lost placeholders and tags, missing plural forms, numbers, spaces and",
      "more, and spelling and grammar that AI reads. See QA checks in the API description.",
    ),
  },
  {
    name: "Translation memory",
    description: text(
      "What was translated before for the same text or one like it: in the projects of one owner, and in TMX files",
      "that they imported. See Translation memory in the API description.",
    ),
  },
  {
    name: "Comments",
    description: text(
      "What people ask and answer about a string, in one language or as a whole. Naming somebody tells them. See",
      "Comments and notifications in the API description.",
    ),
  },
  { name: "Notifications", description: "What is new for a person in all of their projects, and which emails about comments they get." },
  {
    name: "Import and export",
    description: "Bring translation files in and get them back, in the formats that FileFormat lists.",
  },
  { name: "Machine translation", description: "Fill missing translations with AI." },
  { name: "Screenshots", description: "Images attached to keys as context for translators." },
  {
    name: "Deliveries",
    description: "Strings of a project as files at a public address, where apps get them without a key. See Deliveries in the API description.",
  },
  { name: "Sites", description: "The sites that show the strings of a project, and what is needed to edit a string that somebody picked on one." },
  { name: "Webhooks", description: "Signed HTTP callbacks for key, translation, comment, bulk, import, machine translation and delivery events." },
  {
    name: "OAuth",
    description: text(
      "Consent and connected-app management behind the OAuth authorization server that protects the MCP endpoint.",
      "Used by the dashboard consent screen and its Connect page.",
    ),
  },
  {
    name: "Team",
    description: text(
      "Teams: a project's owner invites people by email into the projects they own, and they work there as",
      "members. Each person on an owner's team holds one seat of the owner's plan, and so does each pending",
      "invite. See Teams in the API description.",
    ),
  },
  {
    name: "Billing",
    description: text(
      "Plans, prices and the signed-in account's plan, usage and AI credits; checkout, plan switches and the",
      "customer portal through Polar, and the webhook Polar reports payments to. See Plans in the API",
      "description.",
    ),
  },
];

// ---------- schemas ----------

const schemas: Record<SchemaName, JsonObject> = {
  Error: {
    type: "object",
    description: "Envelope of every error response.",
    required: ["error"],
    properties: {
      error: {
        type: "object",
        required: ["code", "message"],
        properties: {
          code: {
            type: "string",
            description: text(
              "Stable machine-readable code: validation, unauthorized, forbidden, seat_suspended, not_found,",
              "conflict, expired, plan_limit, billing_disabled, billing_unavailable, email_unavailable,",
              "mt_unavailable, storage_unavailable, database_unavailable, overloaded, limit_reached, too_large, would_be_empty or internal.",
            ),
            examples: ["validation"],
          },
          message: { type: "string", description: "Human-readable explanation." },
          details: {
            type: "object",
            description: "Optional structured context, for example the offending field.",
            examples: [{ field: "key" }],
          },
        },
      },
    },
  },
  Ok: { type: "object", required: ["ok"], properties: { ok: OK_TRUE } },
  Health: {
    type: "object",
    required: ["ok", "version"],
    properties: {
      ok: OK_TRUE,
      version: { type: "string", description: "locodeck version of this instance.", examples: [VERSION] },
    },
  },
  OpenApiDocument: {
    type: "object",
    description: "An OpenAPI 3.1 document (this one).",
    required: ["openapi", "info", "servers", "paths", "components"],
    properties: {
      openapi: { type: "string", const: "3.1.0" },
      info: { type: "object" },
      servers: arrayOf({ type: "object" }),
      paths: { type: "object" },
      webhooks: { type: "object" },
      components: { type: "object" },
    },
  },

  // ----- accounts and tokens -----
  User: {
    type: "object",
    required: ["id", "email", "name"],
    properties: {
      id: UUID,
      email: { type: "string", format: "email", description: "Login email, stored lowercased." },
      name: { type: "string", description: "Display name." },
    },
  },
  UserProfile: {
    allOf: [
      schemaRef("User"),
      {
        type: "object",
        required: ["language", "created_at"],
        properties: {
          language: { type: ["string", "null"], description: "The language the dashboard and the emails of this account are in, or null while it is not known." },
          created_at: TIMESTAMP,
        },
      },
    ],
  },
  ProfileUpdateRequest: {
    type: "object",
    required: ["language"],
    properties: { language: { type: "string", enum: Object.keys(LANGUAGES), description: "A language that the dashboard speaks." } },
  },
  SignupRequest: {
    type: "object",
    required: ["email", "password"],
    properties: {
      email: {
        type: "string",
        format: "email",
        maxLength: 254,
        description: "Login email. Stored lowercased; must be unique on this instance.",
      },
      password: { type: "string", minLength: 8, maxLength: 1024, writeOnly: true },
      name: {
        type: "string",
        maxLength: 100,
        description: "Display name. Defaults to the part of the email before the @.",
      },
      turnstile_token: {
        type: "string",
        maxLength: 2048,
        writeOnly: true,
        description: text(
          "Token from the Cloudflare Turnstile widget, rendered with the site key from GET /v1/auth/config and the",
          "action signup. Required when that site key is not null, ignored otherwise. A token works for one",
          "sign-up and expires after 300 seconds.",
        ),
      },
    },
  },
  AuthConfig: {
    type: "object",
    required: ["turnstile_site_key", "billing", "password_reset", "email_code", "guide_emails", "providers", "ai_makers", "site"],
    properties: {
      turnstile_site_key: {
        type: ["string", "null"],
        description: text(
          "Cloudflare Turnstile site key when sign-ups on this instance need a browser check, else null. A sign-up",
          "form renders the widget with it and sends the widget's token as turnstile_token.",
        ),
      },
      billing: {
        type: "boolean",
        description: text(
          "Whether this instance sells plans through Polar. When true, accounts are limited by their plan and",
          "the billing operations work; when false there are no plan limits.",
        ),
      },
      password_reset: {
        type: "boolean",
        description: "Whether this instance can email a link that sets a new password (POST /v1/auth/password/forgot).",
      },
      email_code: {
        type: "boolean",
        description: "Whether people can sign in and sign up with a code sent by email (POST /v1/auth/code).",
      },
      guide_emails: {
        type: "boolean",
        description: "Whether new people get a few emails that help them start, and can ask for news. PATCH /v1/notifications/settings turns either on or off.",
      },
      providers: {
        type: "array",
        description: "The providers people can sign in and sign up with, Google, GitHub, both or none.",
        items: {
          type: "object",
          required: ["id", "name", "authorize_url"],
          properties: {
            id: schemaRef("ProviderId"),
            name: { type: "string", description: "What to call it on a button." },
            authorize_url: {
              type: "string",
              format: "uri",
              description: text(
                "Where to send the browser. Add state, code_challenge and code_challenge_method=S256 (PKCE) first.",
                "The person comes back to the dashboard's page /#/continue of this instance.",
              ),
            },
          },
        },
      },
      ai_makers: {
        ...arrayOf({ type: "string", enum: ["anthropic", "openai", "google"] }),
        description:
          "Whose models have the last word on AI translations, and so may read the texts: the first one's, and the next one's where it gives no answer. When empty, a model at Cloudflare does all of it.",
      },
      site: {
        ...nullable({
          type: "object",
          required: ["operator", "contact", "country", "status_url"],
          properties: {
            operator: { type: "string", description: "The person or company the terms of this instance are with." },
            contact: { type: ["string", "null"], description: "Where people write to them; null when it is not set." },
            country: { type: ["string", "null"], description: "The country whose law applies; null when it is not set." },
            status_url: {
              type: ["string", "null"],
              format: "uri",
              description: "The page that says whether this instance works; null when it is not set.",
            },
          },
        }),
        description: text(
          "Who runs this instance, for its public pages (landing page, pricing, terms and privacy policy). Null on",
          "an instance without them, which opens on its sign-in page.",
        ),
      },
    },
  },
  LoginRequest: {
    type: "object",
    required: ["email", "password"],
    properties: {
      email: { type: "string", maxLength: 254, description: "Account email, matched case-insensitively." },
      password: { type: "string", minLength: 1, maxLength: 1024, writeOnly: true },
    },
  },
  PasswordForgotRequest: {
    type: "object",
    required: ["email"],
    properties: {
      email: { type: "string", format: "email", maxLength: 254, description: "Account email, matched case-insensitively." },
    },
  },
  PasswordResetRequest: {
    type: "object",
    required: ["token", "password"],
    properties: {
      token: { type: "string", maxLength: 200, writeOnly: true, description: "The token parameter of the emailed link." },
      password: { type: "string", minLength: 8, maxLength: 1024, writeOnly: true, description: "The new password." },
    },
  },
  AccountDeleteRequest: {
    type: "object",
    description: text(
      "One proof that the account is the caller's: its password; the request and code of a login code sent to",
      "its address (POST /v1/auth/code); or, for an account without a password, a connected provider with a new",
      "code from it.",
    ),
    anyOf: [{ required: ["password"] }, { required: ["request", "code"] }, { required: ["provider", "code", "code_verifier"] }],
    properties: {
      password: { type: "string", minLength: 1, maxLength: 1024, writeOnly: true, description: "The account's password." },
      request: { type: "string", maxLength: 200, writeOnly: true, description: "request from POST /v1/auth/code." },
      provider: schemaRef("ProviderId"),
      code: { type: "string", maxLength: 2048, writeOnly: true, description: "The emailed code, or the provider's code." },
      code_verifier: { type: "string", maxLength: 128, writeOnly: true, description: "The PKCE verifier of the provider's code." },
    },
  },
  AuthSession: {
    type: "object",
    required: ["user", "token"],
    properties: {
      user: schemaRef("User"),
      token: {
        type: "string",
        pattern: PAT_PATTERN,
        description: "A new user PAT. It is shown only in this response; send it as `Authorization: Bearer <token>`.",
      },
    },
  },
  NewSession: {
    allOf: [
      schemaRef("AuthSession"),
      {
        type: "object",
        required: ["created"],
        properties: { created: { type: "boolean", description: "Whether the account was made by this call." } },
      },
    ],
  },
  LoginCodeRequest: {
    type: "object",
    required: ["email"],
    properties: {
      email: { type: "string", format: "email", maxLength: 254, description: "Where to send the code, matched case-insensitively." },
      signup: {
        type: "boolean",
        default: false,
        description: "Whether the code may make an account when the address has none. Without it such an address gets no email.",
      },
      name: { type: "string", maxLength: 100, description: "Name of an account the code makes; the part of the address before @ by default." },
      turnstile_token: {
        type: "string",
        maxLength: 2048,
        description: "As at sign-up: required with signup when GET /v1/auth/config returns a turnstile_site_key.",
      },
    },
  },
  LoginCodeSent: {
    type: "object",
    required: ["request", "expires_in"],
    properties: {
      request: { type: "string", description: "A secret the code works together with. Keep it until the code is typed in, and show it to nobody." },
      expires_in: { ...COUNT, description: "Seconds the code works." },
    },
  },
  LoginCodeVerifyRequest: {
    type: "object",
    required: ["request", "code"],
    properties: {
      request: { type: "string", maxLength: 200, writeOnly: true, description: "request from POST /v1/auth/code." },
      code: { type: "string", maxLength: 40, writeOnly: true, description: "The 6 digits from the email. Spaces and hyphens are ignored.", examples: ["482913"] },
      other_access: {
        type: "string",
        enum: ["keep", "end"],
        description: text(
          "The answer to 409 confirm_access. keep: the other ways into the account are the caller's. end: they are",
          "not, so the password, every connected provider, sign-in, personal token and connected app ends.",
        ),
      },
    },
  },
  ProviderId: { type: "string", enum: ["google", "github"] },
  ProviderGrant: {
    type: "object",
    required: ["code", "code_verifier"],
    properties: {
      code: { type: "string", maxLength: 2048, writeOnly: true, description: "The code the provider sent the browser back with." },
      code_verifier: { type: "string", maxLength: 128, writeOnly: true, description: "The PKCE verifier whose challenge the browser went there with." },
    },
  },
  ConnectedAccount: {
    type: "object",
    required: ["provider", "label", "connected_at"],
    properties: {
      provider: schemaRef("ProviderId"),
      label: { type: "string", description: "The address of the Google account or the login of the GitHub account, as of the last sign-in with it." },
      connected_at: TIMESTAMP,
    },
  },
  SignInMethods: {
    type: "object",
    required: ["email", "password", "email_code", "providers", "can_connect"],
    properties: {
      email: { type: "string", format: "email" },
      password: { type: "boolean", description: "Whether the account has a password." },
      email_code: { type: "boolean", description: "Whether this instance sends login codes, which then open the account too." },
      providers: { type: "array", items: schemaRef("ConnectedAccount") },
      can_connect: { type: "boolean", description: "Whether this token is a sign-in from the last 15 minutes, which connecting Google or GitHub takes." },
    },
  },
  DeviceLoginStartRequest: {
    type: "object",
    required: ["project"],
    properties: {
      project: {
        type: "string",
        maxLength: 64,
        pattern: SLUG_PATTERN,
        description: text(
          "Slug of the project the key is for. Any well-formed slug is accepted: whether the project exists shows",
          "only to its owner, on the approval page.",
        ),
      },
      client_name: {
        type: "string",
        maxLength: 200,
        default: "locodeck CLI",
        description: text(
          "What the client calls itself. The approval page shows it as reported, and it becomes the name of the",
          "key. Control and invisible characters become spaces, and at most 100 characters are kept.",
        ),
        examples: ["locodeck CLI on build-box"],
      },
    },
  },
  DeviceLoginStarted: {
    type: "object",
    required: [
      "device_code",
      "user_code",
      "verification_uri",
      "verification_uri_complete",
      "expires_in",
      "expires_at",
      "interval",
      "project",
      "scopes",
    ],
    properties: {
      device_code: {
        type: "string",
        pattern: "^ldk_dev_[0-9a-f]{48}$",
        description: "Secret that collects the key once the request is approved. Keep it to the client; never show it.",
      },
      user_code: {
        type: "string",
        pattern: `^${USER_CODE_LETTERS}{4}-${USER_CODE_LETTERS}{4}$`,
        description: "The code to show the user, who checks that the approval page shows the same one.",
      },
      verification_uri: {
        type: "string",
        format: "uri",
        description: "Where the user approves: /device on this instance, which opens the dashboard's approval page.",
      },
      verification_uri_complete: {
        type: "string",
        format: "uri",
        description: "verification_uri with the code filled in. Show this link together with user_code.",
      },
      expires_in: { type: "integer", minimum: 1, description: "Seconds until the request expires (900)." },
      expires_at: TIMESTAMP,
      interval: {
        type: "integer",
        minimum: 1,
        description: "Seconds to wait between two calls of POST /v1/auth/device/token.",
      },
      project: { type: "string", description: "The project slug, as requested." },
      scopes: { ...arrayOf(schemaRef("Scope")), description: "What the key will be allowed to do: read and write." },
    },
  },
  DeviceLoginTokenRequest: {
    type: "object",
    required: ["device_code"],
    properties: {
      device_code: {
        type: "string",
        maxLength: 200,
        writeOnly: true,
        description: "device_code from POST /v1/auth/device.",
      },
    },
  },
  DeviceLoginPending: {
    type: "object",
    required: ["status", "interval", "expires_at"],
    properties: {
      status: { type: "string", const: "pending" },
      interval: { type: "integer", minimum: 1, description: "Seconds to wait before asking again." },
      expires_at: { ...TIMESTAMP, description: "When the request expires unless it is approved before." },
    },
  },
  DeviceLoginApproved: {
    type: "object",
    required: ["status", "key", "key_id", "name", "scopes", "project"],
    properties: {
      status: { type: "string", const: "approved" },
      key: {
        type: "string",
        pattern: PROJECT_KEY_PATTERN,
        description: text(
          "The new project API key, handed out once, in this response. Store it where only this client can read",
          "it and never show it; send it as `Authorization: Bearer <key>`.",
        ),
      },
      key_id: { ...UUID, description: "The key's id in GET /v1/projects/{slug}/api-keys, where the owner can revoke it." },
      name: { type: "string", description: "The key's name: the client_name of the request." },
      scopes: arrayOf(schemaRef("Scope")),
      project: PROJECT_NAME,
    },
  },
  DeviceLogin: {
    type: "object",
    required: ["user_code", "status", "client_name", "scopes", "requested_project", "project", "created_at", "expires_at"],
    properties: {
      user_code: { type: "string", description: "The code, written XXXX-XXXX." },
      status: {
        type: "string",
        enum: ["pending", "approved", "denied"],
        description: "approved: the client has not collected its key yet.",
      },
      client_name: { type: "string", description: "What the client calls itself. Any client can claim any name." },
      scopes: { ...arrayOf(schemaRef("Scope")), description: "What the key will be allowed to do." },
      requested_project: { type: "string", description: "The project slug the client asked for." },
      project: {
        ...nullable(PROJECT_NAME),
        description: "The project when the signed-in user owns it, else null: only the project's owner can decide.",
      },
      created_at: TIMESTAMP,
      expires_at: TIMESTAMP,
    },
  },
  DeviceLoginDecision: {
    type: "object",
    required: ["status", "user_code", "client_name", "scopes", "project"],
    properties: {
      status: { type: "string", enum: ["approved", "denied"] },
      user_code: { type: "string" },
      client_name: { type: "string" },
      scopes: arrayOf(schemaRef("Scope")),
      project: PROJECT_NAME,
    },
  },
  Token: {
    type: "object",
    required: ["id", "name", "created_at", "last_used_at", "current"],
    properties: {
      id: UUID,
      name: { type: "string", description: "Label. Tokens issued by signup and login are named signup and login." },
      created_at: TIMESTAMP,
      last_used_at: { ...NULLABLE_TIMESTAMP, description: "Time of the last request made with the token; null if unused." },
      current: { type: "boolean", description: "Whether this request was made with the token. Deleting it signs the caller out." },
    },
  },
  TokenCreateRequest: {
    type: "object",
    properties: { name: { type: "string", maxLength: 100, default: "token", description: "Label for the token." } },
  },
  TokenCreated: {
    type: "object",
    required: ["id", "token"],
    properties: {
      id: UUID,
      token: { type: "string", pattern: PAT_PATTERN, description: "The new PAT. It is shown only in this response." },
    },
  },

  // ----- projects -----
  ProjectSummary: {
    type: "object",
    required: ["id", "slug", "name", "created_at", "role", "permission", "languages", "owner", "suspended"],
    properties: {
      id: UUID,
      slug: { type: "string" },
      name: { type: "string" },
      created_at: TIMESTAMP,
      role: { type: "string", enum: ["owner", "member"], description: "Whether the user owns the project or works in it as a member." },
      permission: schemaRef("Permission"),
      languages: RIGHT_LANGUAGES,
      owner: {
        type: "object",
        required: ["id", "name"],
        description: "The project's owner, whose plan the project uses.",
        properties: { id: UUID, name: { type: "string" } },
      },
      suspended: {
        type: "boolean",
        description: text(
          "true for a member project whose access is paused because the owner's plan has fewer seats than people",
          "on the team; its operations answer 403 seat_suspended until the owner adds a seat. Always false for the",
          "user's own projects.",
        ),
      },
    },
  },
  ProjectRole: {
    type: ["string", "null"],
    enum: ["owner", "member", null],
    description: text(
      "What the caller is in the project: owner, member (a person on the owner's team working in it), or null",
      "for a project API key. What a member may do is their right (permission). Renaming and deleting the project",
      "and saying who works in it stay with the owner.",
    ),
  },
  Permission: {
    type: "string",
    enum: [...PERMISSIONS],
    description: text(
      "What a person may do in a project. Each has everything of the one before it.",
      "view: read everything and export.",
      "translate: write texts of the languages they work in, also with AI.",
      "review: approve texts, and take an approval back.",
      "edit: add, rename, move, tag and delete keys and bring them back from the trash, write base-language texts,",
      "change the glossary and screenshots, and create API keys.",
      "manage: change languages, settings and webhooks, and empty the trash. The owner has it, and more.",
    ),
  },
  ProjectGrant: {
    type: "object",
    required: ["slug", "name", "permission", "languages"],
    description: "A project, and what the person may do in it.",
    properties: { slug: { type: "string" }, name: { type: "string" }, permission: schemaRef("Permission"), languages: RIGHT_LANGUAGES },
  },
  ProjectGrantRequest: {
    description: text(
      "The slug of a project the caller owns, or the slug with what the person may do there. A slug alone gives the",
      "right to manage it in every language; where the person has the project already, their right there stays.",
    ),
    anyOf: [
      { type: "string", pattern: SLUG_PATTERN, maxLength: 64 },
      {
        type: "object",
        required: ["slug", "permission"],
        properties: {
          slug: { type: "string", pattern: SLUG_PATTERN, maxLength: 64 },
          permission: schemaRef("Permission"),
          languages: REQUEST_LANGUAGES,
        },
      },
    ],
  },
  ProjectRef: PROJECT_NAME,
  ProjectCreateRequest: {
    type: "object",
    required: ["name"],
    properties: {
      name: { type: "string", minLength: 1, maxLength: 200 },
      slug: {
        type: "string",
        maxLength: 64,
        pattern: SLUG_PATTERN,
        description: text(
          "URL identifier, unique on this instance: lowercase letters, digits and hyphens, starting and ending with",
          "a letter or digit. When omitted it comes from name (project for a name without a Latin letter or a",
          "digit), with a number when that one is taken: metro-bus, then metro-bus-2 to metro-bus-9, then random",
          "digits as in metro-bus-4821.",
        ),
      },
      base_language: {
        $ref: "#/components/schemas/LanguageTag",
        default: "en",
        description: "Tag of the base (source) language, created together with the project.",
      },
    },
  },
  ProjectCreated: {
    type: "object",
    required: ["id", "slug", "name", "base_language", "created_at"],
    properties: {
      id: UUID,
      slug: { type: "string" },
      name: { type: "string" },
      base_language: { type: "string", description: "Tag of the base language." },
      created_at: TIMESTAMP,
    },
  },
  Project: {
    type: "object",
    required: ["id", "slug", "name", "about", "auto_mt", "memory_fill", "shares_memory", "checks", "languages", "key_count", "access", "role", "owner"],
    properties: {
      id: UUID,
      slug: { type: "string" },
      name: { type: "string" },
      about: {
        type: "string",
        description: "What the app is, who uses it and how it speaks to them. Machine translation reads it. Empty when not set.",
      },
      auto_mt: {
        type: "boolean",
        description: "When true, base-language edits are machine translated into empty target languages.",
      },
      memory_fill: {
        type: "boolean",
        description: "When true, an empty translation gets what people approved for the same text before, without AI and without credits.",
      },
      shares_memory: { type: "boolean", description: "When true, the memory gives the texts of this project to the owner's other projects." },
      checks: { $ref: "#/components/schemas/QASeverities", description: "How much each check matters in this project, for every check." },
      languages: { ...arrayOf(schemaRef("LanguageSummary")), description: "Base language first, then by tag." },
      key_count: COUNT,
      access: schemaRef("ProjectAccess"),
      role: schemaRef("ProjectRole"),
      owner: {
        type: "object",
        required: ["name"],
        description: "The project's owner, whose plan the project uses.",
        properties: { name: { type: "string" } },
      },
    },
  },
  ProjectAccess: {
    type: "object",
    required: ["scopes", "permission", "languages"],
    description: text(
      "What the credential that made this request may do in the project: what both its scopes and the right allow.",
      "The right is the caller's; for a project API key, that of the person who created it, as it is now.",
    ),
    properties: {
      scopes: {
        ...arrayOf(schemaRef("Scope")),
        description: text(
          "In the order read, write, translate: all three for a signed-in user, the key's own for a project API",
          "key, those granted for a connected app.",
        ),
      },
      permission: schemaRef("Permission"),
      languages: RIGHT_LANGUAGES,
    },
  },
  ProjectUpdateRequest: {
    type: "object",
    minProperties: 1,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 200, description: "New project name. Only the owner can rename." },
      about: {
        type: ["string", "null"],
        maxLength: ABOUT_MAX_LENGTH,
        description: text(
          "What the app is, who uses it and how it speaks to them, for machine translation, such as: A bus ticket app",
          "for students. Friendly and short. An empty text or null clears it.",
        ),
      },
      auto_mt: {
        type: "boolean",
        description: text(
          "Turn automatic machine translation on or off. When on, every changed base-language text written with",
          "PUT /v1/projects/{slug}/translations is machine translated in the background into the project languages",
          "whose translation is still empty.",
        ),
      },
      memory_fill: {
        type: "boolean",
        description: text(
          "Whether an empty translation is filled when people approved one for the same base text before, in this project",
          "or in another one of the owner that shares its texts. It needs no AI and costs no credits.",
        ),
      },
      shares_memory: { type: "boolean", description: "Whether the memory gives the texts of this project to the owner's other projects." },
      checks: { $ref: "#/components/schemas/QASeverityChanges", description: "How much checks matter, by their code. Those that are left out stay as they are; null puts one back to its default." },
    },
  },
  Stats: {
    type: "object",
    required: ["project", "total_keys", "languages"],
    properties: {
      project: { type: "string", description: "Project slug." },
      total_keys: COUNT,
      languages: { ...arrayOf(schemaRef("LanguageStats")), description: "Base language first, then by tag." },
    },
  },
  LanguageStats: {
    type: "object",
    required: ["tag", "name", "is_base", "total_keys", "translated", "reviewed", "machine", "percent"],
    properties: {
      tag: { type: "string" },
      name: { type: "string" },
      is_base: { type: "boolean" },
      total_keys: COUNT,
      translated: { ...COUNT, description: "Keys with non-empty text in this language." },
      reviewed: { ...COUNT, description: "Non-empty translations in the reviewed state." },
      machine: { ...COUNT, description: "Non-empty translations produced by machine translation (mt = 1)." },
      percent: {
        type: "integer",
        minimum: 0,
        maximum: 100,
        description: "Rounded share of keys with text; 100 when the project has no keys.",
      },
    },
  },

  // ----- project API keys -----
  Scope: {
    type: "string",
    enum: ["read", "write", "translate"],
    description: text(
      "read: read languages, keys, tags, translations, history, QA results, stats, screenshots and the versions of deliveries, and export files.",
      "Together with write or translate, also the trash and the operations of the last 24 hours.",
      "write: create, change and delete languages, keys, tags, translations (including review, import, bulk actions,",
      "taking them back and restoring from the trash), screenshots, deliveries, sites and webhooks. Listing webhooks and their deliveries, and creating one, needs both read and write.",
      "So does listing, creating, changing and publishing deliveries, whose addresses show the texts of the project, and listing sites.",
      "translate: machine translation, including auto-MT after base-language writes.",
    ),
  },
  ApiKey: {
    type: "object",
    required: ["id", "name", "scopes", "created_at", "last_used_at", "created_by", "paused"],
    properties: {
      id: UUID,
      name: { type: "string" },
      scopes: arrayOf(schemaRef("Scope")),
      created_at: TIMESTAMP,
      last_used_at: NULLABLE_TIMESTAMP,
      created_by: CREATED_BY,
      paused: pausedProperty(
        "key",
        "Meanwhile requests with it get 401 unauthorized, or 403 seat_suspended while that seat is suspended.",
      ),
    },
  },
  ApiKeyCreateRequest: {
    type: "object",
    properties: {
      name: { type: "string", maxLength: 100, default: "key", description: "Label for the key." },
      scopes: {
        type: "string",
        maxLength: 100,
        default: "read,write",
        description: text(
          "Comma-separated scopes out of read, write and translate. A JSON array is rejected;",
          "unknown scope names return 400.",
        ),
        examples: ["read", "read,write,translate"],
      },
    },
  },
  ApiKeyCreated: {
    type: "object",
    required: ["id", "name", "scopes", "key"],
    properties: {
      id: UUID,
      name: { type: "string" },
      scopes: arrayOf(schemaRef("Scope")),
      key: {
        type: "string",
        pattern: PROJECT_KEY_PATTERN,
        description: "The API key. It is shown only in this response; send it as `Authorization: Bearer <key>`.",
      },
    },
  },

  // ----- languages -----
  LanguageTag: {
    type: "string",
    maxLength: 20,
    pattern: LANGUAGE_TAG_PATTERN,
    description: "Language tag: a 2 or 3 letter language code with optional subtags, for example en, vi, pt-BR.",
    examples: ["vi"],
  },
  LanguageSummary: {
    type: "object",
    required: ["tag", "name", "is_base", "note", "checks"],
    properties: {
      tag: { type: "string" },
      name: { type: "string" },
      is_base: { type: "boolean", description: "true for the base language." },
      note: LANGUAGE_NOTE,
      checks: LANGUAGE_CHECKS,
    },
  },
  Language: {
    type: "object",
    required: ["tag", "name", "is_base", "note", "checks", "created_at"],
    properties: {
      tag: { type: "string" },
      name: { type: "string" },
      is_base: { type: "boolean", description: "true for the base language." },
      note: LANGUAGE_NOTE,
      checks: LANGUAGE_CHECKS,
      created_at: TIMESTAMP,
    },
  },
  LanguageCreateRequest: {
    type: "object",
    required: ["tag"],
    properties: {
      tag: schemaRef("LanguageTag"),
      name: { type: "string", maxLength: 100, description: "Display name. Defaults to the tag." },
    },
  },
  LanguageCreated: {
    type: "object",
    required: ["id", "tag", "name", "is_base", "note"],
    properties: {
      id: UUID,
      tag: { type: "string" },
      name: { type: "string" },
      is_base: { type: "boolean", description: "true when this became the base language (first language of the project)." },
      note: LANGUAGE_NOTE,
    },
  },
  LanguageUpdateRequest: {
    type: "object",
    minProperties: 1,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 100, description: "New display name." },
      is_base: {
        type: "boolean",
        description: "true makes this language the base language (the previous base becomes a target); false is ignored.",
      },
      note: {
        type: "string",
        maxLength: 500,
        description: "What a translator into this language has to know, such as: Say bạn, never quý khách. Machine translation reads it. An empty text takes it away.",
      },
      checks: {
        $ref: "#/components/schemas/QASeverityChanges",
        description: "How much checks matter in this language, by their code. Those that are left out stay as they are; null goes back to what the project says.",
      },
    },
  },

  // ----- keys -----
  Glossary: {
    type: "object",
    required: ["data", "limit"],
    properties: {
      data: { ...arrayOf(schemaRef("GlossaryEntry")), description: "Every entry, by term." },
      limit: { ...COUNT, description: "The most entries a glossary holds." },
    },
  },
  GlossaryEntry: {
    type: "object",
    required: ["id", "term", "note", "keep", "translations", "updated_at"],
    properties: {
      id: UUID,
      term: { type: "string", description: "The word or phrase in the base language." },
      note: { type: "string", description: "What it means, for translators and for machine translation. Empty when not set." },
      keep: { type: "boolean", description: "When true, the term is never translated, such as the name of a product." },
      translations: {
        type: "object",
        additionalProperties: { type: "string" },
        description: "How the term is translated, by language tag. Empty when keep is true.",
        examples: [{ vi: "trạm", de: "Haltestelle" }],
      },
      updated_at: TIMESTAMP,
    },
  },
  GlossaryChange: {
    type: "object",
    description: "An entry to add or to change. It needs an id or a term.",
    anyOf: [{ required: ["id"] }, { required: ["term"] }],
    properties: {
      id: { type: "string", description: "The entry to change. With an id, term is its new term." },
      term: { type: "string", minLength: 1, maxLength: TERM_MAX_LENGTH },
      new: { type: "boolean", description: "true: only add it. When the glossary has the term already, nothing is written (409). Not with an id." },
      note: { type: ["string", "null"], maxLength: NOTE_MAX_LENGTH, description: "An empty text or null clears it." },
      keep: {
        type: "boolean",
        description: text(
          "true: never translated. The translations of the entry go, and none can be given with it (400). An entry",
          "that has it loses it again when it gets a translation.",
        ),
      },
      translations: {
        type: "object",
        additionalProperties: { type: ["string", "null"], maxLength: TERM_MAX_LENGTH },
        description: text(
          "By tag of a language of the project, without the base language. Languages that are left out stay; an",
          "empty text or null takes one away.",
        ),
      },
    },
  },
  GlossaryUpdateRequest: {
    type: "object",
    minProperties: 1,
    properties: {
      set: { ...arrayOf(schemaRef("GlossaryChange")), maxItems: GLOSSARY_MAX_CHANGES },
      remove: {
        ...arrayOf({ type: "string", minLength: 1 }),
        maxItems: GLOSSARY_MAX_CHANGES,
        description: "IDs or terms of the entries to delete, whatever the case of the letters. One that is not there is no error.",
      },
    },
  },
  KeyName: {
    type: "string",
    minLength: 1,
    maxLength: 500,
    description: "Key name, unique within its namespace. Dots are the usual separator. In a path, percent-encode it, / included.",
    examples: ["home.title"],
  },
  Namespace: {
    type: "string",
    maxLength: 200,
    default: "default",
    description: "Namespace that groups keys. Omitted or empty means default.",
    examples: ["default"],
  },
  KeyReference: {
    type: "object",
    required: ["key"],
    description: "A key by its name.",
    properties: { namespace: schemaRef("Namespace"), key: schemaRef("KeyName") },
  },
  Key: {
    type: "object",
    required: ["id", "namespace", "key", "description", "max_length", "tags", "created_at"],
    properties: {
      id: UUID,
      namespace: { type: "string" },
      key: { type: "string" },
      description: { type: "string", description: "Context for translators; empty string when unset." },
      max_length: MAX_LENGTH,
      tags: TAG_LIST,
      created_at: TIMESTAMP,
      comments: { ...COUNT, description: `${OPEN_THREADS} on the key, in every language and about it as a whole. Not there for a project API key that only reads.` },
    },
  },
  KeyPage: {
    type: "object",
    required: ["data", "next_cursor"],
    properties: {
      data: arrayOf(schemaRef("Key")),
      next_cursor: { type: ["string", "null"], description: "Cursor for the next page; null on the last page." },
    },
  },
  KeyCreateRequest: {
    type: "object",
    required: ["key"],
    properties: {
      key: schemaRef("KeyName"),
      namespace: schemaRef("Namespace"),
      description: { type: "string", maxLength: 1000, description: "Context for translators." },
      max_length: MAX_LENGTH,
      tags: { ...TAGS_FIELD, description: "Tags for the key." },
    },
  },
  KeyCreated: {
    type: "object",
    required: ["id", "namespace", "key", "description", "max_length", "tags"],
    properties: {
      id: UUID,
      namespace: { type: "string" },
      key: { type: "string" },
      description: { type: "string" },
      max_length: MAX_LENGTH,
      tags: { ...TAG_LIST, description: "The tags of the key, as the project spells them." },
    },
  },
  KeyUpdateRequest: {
    type: "object",
    minProperties: 1,
    properties: {
      key: { $ref: "#/components/schemas/KeyName", description: "New key name." },
      namespace: {
        type: "string",
        minLength: 1,
        maxLength: 200,
        description: "Namespace to move the key to.",
      },
      description: { type: "string", maxLength: 1000, description: "New description; an empty string clears it." },
      max_length: { ...MAX_LENGTH, description: "The most characters a text of this key may have; null takes the limit away." },
      tags: { ...TAGS_FIELD, description: "All tags of the key: they replace the ones it has. An empty array takes them off." },
    },
  },
  KeyDeleted: {
    type: "object",
    required: ["ok", "operation"],
    properties: { ok: OK_TRUE, operation: { ...UUID, description: "The deletion, which can be taken back for 24 hours." } },
  },
  KeysDeleteRequest: {
    type: "object",
    required: ["keys"],
    properties: {
      namespace: schemaRef("Namespace"),
      keys: {
        ...arrayOf({ type: "string", minLength: 1, maxLength: 500 }),
        minItems: 1,
        maxItems: 500,
        description: "Names of the keys to delete, all in this namespace. Nothing else is deleted.",
      },
    },
  },
  KeysDeleted: {
    type: "object",
    required: ["namespace", "deleted", "operation"],
    properties: {
      namespace: { type: "string" },
      deleted: { ...arrayOf({ type: "string" }), description: "The keys that existed and were deleted, sorted by name." },
      operation: { type: ["string", "null"], format: "uuid", description: "The deletion, which can be taken back for 24 hours; null when no key was deleted." },
    },
  },

  // ----- tags -----
  TagName: {
    type: "string",
    minLength: 1,
    maxLength: TAG_MAX_LENGTH,
    description: text(
      `A tag: 1 to ${TAG_MAX_LENGTH} characters, without a comma, an asterisk or a hyphen in front. The case of ASCII letters does`,
      `not matter, and the spelling the project had first stays. A key has at most ${TAGS_PER_KEY} tags; a project has at most`,
      `${TAGS_PER_PROJECT} (409 conflict, with the new tags and the limit in details).`,
    ),
    examples: ["release-2"],
  },
  TagCount: {
    type: "object",
    required: ["tag", "keys"],
    properties: { tag: { type: "string" }, keys: { ...COUNT, description: "Keys with this tag." } },
  },
  TagRenameRequest: {
    type: "object",
    required: ["tag"],
    properties: { tag: schemaRef("TagName") },
  },
  TagRemoved: {
    type: "object",
    required: ["ok", "keys"],
    properties: { ok: OK_TRUE, keys: { ...COUNT, description: "Keys that had the tag." } },
  },

  // ----- many keys at once -----
  KeyFilter: {
    type: "object",
    additionalProperties: false,
    description: text(
      "Keys that fit every field that is given; an empty object is every key of the project. The fields mean what",
      "the parameters of GET /v1/projects/{slug}/translations/matrix mean. One that is not known, or that is there and",
      "says nothing (an empty text, only commas, null), is refused with 400, and so is a filter with fields that narrow",
      "nothing, such as missing: false alone.",
    ),
    properties: {
      namespace: { type: "string", minLength: 1, maxLength: 200 },
      q: { type: "string", minLength: 1, description: "Part of the key's name." },
      search: { type: "string", minLength: 1, maxLength: 500, description: "Text in the key's name, its base text or a text of the languages." },
      tag: { type: "string", minLength: 1, description: "Tags with commas between, as in the tag parameter of the lists.", examples: ["release-2,-old"] },
      state: { type: "string", minLength: 1, description: "One state or several with commas between.", examples: ["translated"] },
      missing: { type: "boolean", description: "Only keys without a text in at least one of the languages." },
      comments: COMMENTED,
      languages: {
        ...arrayOf(schemaRef("LanguageTag")),
        minItems: 1,
        description: "The languages that search, state, missing and comments look at; refused (400) without one of these. Default: the languages of the action; for an action without them, every language.",
      },
    },
  },
  BulkRequest: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    description: text(
      "Exactly one of keys and filter says which keys. A field that is not known, or that the action does not take,",
      "is refused (400): namespace beside delete, for example, belongs into filter.",
    ),
    oneOf: [{ required: ["keys"] }, { required: ["filter"] }],
    properties: {
      action: {
        type: "string",
        enum: ["approve", "unapprove", "copy", "clear", "fix", "tag", "untag", "move", "delete"],
        description: text(
          "On the texts of languages: approve (translated becomes reviewed), unapprove (the other way), copy (the",
          "texts of from into languages), clear (texts become empty) and fix (what the checks in codes find is put",
          "right, where there is one right answer). On the keys themselves: tag, untag, move",
          "(to namespace) and delete (into the trash). To fill texts with AI, use POST /v1/projects/{slug}/translate.",
        ),
      },
      languages: {
        ...arrayOf(schemaRef("LanguageTag")),
        minItems: 1,
        description: "The languages whose texts approve, unapprove, copy, clear and fix change; required for these, and refused (400) for the others.",
      },
      keys: { ...arrayOf(schemaRef("KeyReference")), minItems: 1, maxItems: 500, description: "The keys by name. For approve, unapprove, copy and clear fewer than 500 with more than 10 languages, and for fix with more than 2, see above." },
      filter: schemaRef("KeyFilter"),
      from: { $ref: "#/components/schemas/LanguageTag", description: "copy: the language whose texts are copied. A key without a text in it is passed over." },
      only_missing: { type: "boolean", default: false, description: "copy: write only where the text is empty." },
      codes: { ...arrayOf(schemaRef("QACode")), minItems: 1, description: "fix: the checks whose findings are put right; required for it." },
      tags: {
        ...arrayOf({ type: "string" }),
        minItems: 1,
        description: text(
          `tag: the tags to add, at most ${TAGS_PER_KEY}. untag: the tags to take off, at most 50; release-* is every tag that starts`,
          "with release-, and * is every tag.",
        ),
      },
      namespace: { type: "string", minLength: 1, maxLength: 200, description: "move: the namespace the keys go to." },
      dry_run: { type: "boolean", default: false, description: "true changes nothing and answers with what the action would do, for all keys at once. A fix checks every text to know that, so its dry run goes on with next_cursor as the fix does." },
      operation: { type: "string", description: "operation of an earlier answer, to add to that one, so that both are taken back together." },
      cursor: { type: "string", description: "With filter: next_cursor of the answer before, for the keys after those." },
    },
  },
  SkippedKey: {
    type: "object",
    required: ["namespace", "key", "reason"],
    properties: {
      namespace: { type: "string" },
      key: { type: "string" },
      reason: {
        type: "string",
        enum: ["not_found", "name_taken", "too_many_tags"],
        description: text(
          "not_found: no key has this name. name_taken: the namespace it would move to has a key of this name.",
          `too_many_tags: it would have more than ${TAGS_PER_KEY} tags.`,
        ),
      },
    },
  },
  BulkResult: {
    type: "object",
    required: ["action", "operation", "matched", "changed", "changed_keys", "skipped", "next_cursor", "undo_until"],
    properties: {
      action: { type: "string" },
      operation: {
        type: ["string", "null"],
        format: "uuid",
        description: "The action, for the next request and for taking it back. null when nothing has changed yet and on a dry run.",
      },
      dry_run: { type: "boolean", const: true, description: "Present on a dry run: nothing was changed." },
      matched: { ...COUNT, description: "Keys that this request looked at: at most 500, and all of them on a dry run of another action than fix." },
      changed: { ...COUNT, description: "Texts that changed; for tag, untag, move and delete, keys." },
      changed_keys: { ...COUNT, description: "Keys that changed." },
      skipped: { ...arrayOf(schemaRef("SkippedKey")), description: "Keys the action could not be done on, at most 500 besides those not found." },
      next_cursor: { type: ["string", "null"], description: "With filter: more keys are left. Send the request again with this as cursor and with operation." },
      undo_until: { ...NULLABLE_TIMESTAMP, description: "Until when the operation can be taken back." },
    },
  },
  DoneBy: {
    type: "object",
    required: ["type", "name"],
    properties: {
      type: { type: "string", enum: ["user", "api_key", "oauth_app"], description: "A person, a project API key, or an app a person connected." },
      name: {
        type: ["string", "null"],
        description: "The person's name, or the app's. null for a project API key, and for people when a project API key asks.",
      },
    },
  },
  Operation: {
    type: "object",
    required: ["id", "action", "languages", "changed", "created_at", "by", "yours", "undone_at"],
    properties: {
      id: UUID,
      action: {
        type: "string",
        enum: ["approve", "unapprove", "copy", "clear", "fix", "tag", "untag", "move", "delete", "translate"],
        description: "The action; translate is filling with AI. Deleting a key by itself is a delete too.",
      },
      languages: { type: ["array", "null"], items: { type: "string" }, description: "The languages whose texts it changed; null for an action on keys." },
      changed: { ...COUNT, description: "Texts it changed; for an action on keys, keys." },
      created_at: { ...TIMESTAMP, description: "When it began. It can be taken back for 24 hours from then." },
      by: schemaRef("DoneBy"),
      yours: { type: "boolean", description: "Whether the caller did it, and so may take it back without the right to manage the project." },
      undone_at: { ...NULLABLE_TIMESTAMP, description: "When it was taken back; null while it stands." },
    },
  },
  UndoRequest: {
    type: "object",
    properties: { cursor: { type: ["string", "null"], description: "next_cursor of the answer before. Leave it out to begin." } },
  },
  UndoResult: {
    type: "object",
    required: ["undone", "kept", "next_cursor"],
    properties: {
      undone: { ...COUNT, description: "Texts that are as they were before; for an action on keys, keys." },
      kept: { ...COUNT, description: "Texts or keys that somebody changed since. They stay as they are." },
      next_cursor: { type: ["string", "null"], description: "More is left: send the request again with this as cursor. null when all of it is taken back." },
      renamed: { ...arrayOf(schemaRef("RestoredKey")), description: "Deleted keys that came back under another name, as theirs was taken. Only present when there are any." },
    },
  },

  // ----- the trash -----
  RestoredKey: {
    type: "object",
    required: ["id", "namespace", "key"],
    properties: {
      id: UUID,
      namespace: { type: "string" },
      key: { type: "string", description: "The name it has now." },
      renamed_from: { type: "string", description: "The name it was deleted under, when it came back under another one." },
    },
  },
  TrashedKey: {
    type: "object",
    required: ["id", "namespace", "key", "description", "tags", "base_text", "languages", "deleted_at", "deletes_at", "by"],
    properties: {
      id: UUID,
      namespace: { type: "string" },
      key: { type: "string" },
      description: { type: "string" },
      tags: TAG_LIST,
      base_text: { type: ["string", "null"], description: "Its text in the base language; null when it had none." },
      languages: { ...arrayOf({ type: "string" }), description: "The languages it has a text in, base language first." },
      deleted_at: TIMESTAMP,
      deletes_at: { ...TIMESTAMP, description: "When it goes for good: 30 days after it was deleted." },
      by: { ...schemaRef("DoneBy"), description: "Who deleted it." },
    },
  },
  TrashPage: {
    type: "object",
    required: ["data", "total", "next_cursor"],
    properties: {
      data: { ...arrayOf(schemaRef("TrashedKey")), description: "Last deleted first." },
      total: { ...COUNT, description: "Keys in the trash that fit search, on every page." },
      next_cursor: NEXT_CURSOR,
    },
  },
  RestoreRequest: {
    type: "object",
    required: ["ids"],
    properties: {
      ids: { ...arrayOf({ type: "string" }), minItems: 1, maxItems: 500, description: "IDs of keys in the trash." },
      key: { $ref: "#/components/schemas/KeyName", description: "With a single id: the name it comes back under. One that is taken gets 409." },
      namespace: { type: "string", maxLength: 200, description: "With a single id: the namespace it comes back to. Default: the one it was in." },
    },
  },
  RestoreResult: {
    type: "object",
    required: ["restored", "missing"],
    properties: {
      restored: arrayOf(schemaRef("RestoredKey")),
      missing: { ...arrayOf({ type: "string" }), description: "IDs that are not in the trash, or not any more." },
    },
  },
  TrashDeleteRequest: {
    type: "object",
    additionalProperties: false,
    description: "Either ids or all. Any other field is refused (400).",
    oneOf: [{ required: ["ids"] }, { required: ["all"] }],
    properties: {
      ids: { ...arrayOf({ type: "string" }), minItems: 1, maxItems: 500, description: "IDs of keys in the trash." },
      all: { type: "boolean", const: true, description: "Everything in the trash." },
    },
  },
  TrashDeleted: {
    type: "object",
    required: ["deleted"],
    properties: { deleted: { ...COUNT, description: "Keys that are gone for good." } },
  },

  // ----- translations -----
  TranslationState: {
    type: "string",
    enum: ["untranslated", "translated", "reviewed"],
    description: text(
      "untranslated: the text is empty.",
      "translated: has text that is not reviewed yet (machine output starts here).",
      "reviewed: approved with POST /v1/projects/{slug}/translations/review.",
    ),
  },
  Translation: {
    type: "object",
    description: text(
      "One key in one language. text, state, mt and updated_at are null when the key has no translation",
      "in this language yet.",
    ),
    required: ["key_id", "namespace", "key", "description", "max_length", "tags", "text", "state", "mt", "updated_at"],
    properties: {
      key_id: UUID,
      namespace: { type: "string" },
      key: { type: "string" },
      description: { type: "string" },
      max_length: MAX_LENGTH,
      tags: TAG_LIST,
      text: { type: ["string", "null"] },
      state: nullable(schemaRef("TranslationState")),
      mt: { type: ["integer", "null"], enum: [0, 1, null], description: "1 when the text came from machine translation." },
      updated_at: NULLABLE_TIMESTAMP,
      base_text: {
        type: ["string", "null"],
        description: text(
          "Text of the key in the base language, as context for translators. Present when the project has a base",
          "language; null when the base text does not exist.",
        ),
      },
      comments: { ...COUNT, description: `${OPEN_THREADS} on the key about this language, about the base language or about it as a whole. Not there for a project API key that only reads.` },
      issues: ISSUES,
    },
  },
  TranslationPage: {
    type: "object",
    required: ["language", "data", "next_cursor"],
    properties: {
      language: { type: "string", description: "Tag of the requested language." },
      data: arrayOf(schemaRef("Translation")),
      next_cursor: { type: ["string", "null"], description: "Cursor for the next page; null on the last page." },
    },
  },
  MatrixCell: {
    type: "object",
    required: ["text", "state", "mt", "updated_at"],
    properties: {
      text: { type: "string" },
      state: schemaRef("TranslationState"),
      mt: { ...FLAG, description: "1 when the text came from machine translation." },
      updated_at: TIMESTAMP,
    },
  },
  MatrixRow: {
    type: "object",
    required: ["key_id", "namespace", "key", "description", "max_length", "tags", "base_text", "translations"],
    properties: {
      key_id: UUID,
      namespace: { type: "string" },
      key: { type: "string" },
      description: { type: "string" },
      max_length: MAX_LENGTH,
      tags: TAG_LIST,
      base_text: { type: ["string", "null"], description: "Text in the base language; null when missing." },
      translations: {
        type: "object",
        description: "One entry per requested language tag; null when the key has no translation in that language.",
        additionalProperties: nullable(schemaRef("MatrixCell")),
      },
      comments: {
        type: "object",
        description: `${OPEN_THREADS} on the key: by the tag of each requested language, and under an empty name those about the key as a whole, with those about the base language when that is not requested. Not there for a project API key that only reads.`,
        additionalProperties: COUNT,
      },
      issues: {
        type: "object",
        description: "With checks=1: what the checks find, by language tag, for the languages in which they find something. Without it the field is not there.",
        additionalProperties: arrayOf(schemaRef("QAIssue")),
      },
    },
  },
  TranslationMatrix: {
    type: "object",
    required: ["languages", "data", "next_cursor"],
    properties: {
      languages: {
        ...arrayOf({ type: "string" }),
        description: "The requested languages in request order, without duplicates, spelled as the project stores them.",
      },
      data: arrayOf(schemaRef("MatrixRow")),
      next_cursor: { type: ["string", "null"], description: "Cursor for the next page; null on the last page." },
      total: { ...COUNT, description: "With count=1: the keys that fit the filters, on every page." },
    },
  },
  TranslationUpsertRequest: {
    type: "object",
    required: ["key", "language", "text"],
    properties: {
      key: schemaRef("KeyName"),
      namespace: schemaRef("Namespace"),
      language: schemaRef("LanguageTag"),
      text: {
        type: "string",
        maxLength: 100000,
        description: text(
          "ICU message text. Supports {name} placeholders and one-level plural blocks such as",
          "{count, plural, one{# stop} other{# stops}}, also with offset:1. Braces must balance, and every plural,",
          "selectordinal and select block needs an other case. A quoted brace such as '{' counts as a brace of the text",
          "where the braces do not balance otherwise; in l'{name}, {name} is a placeholder.",
          "An empty string clears the translation.",
        ),
      },
      state: {
        $ref: "#/components/schemas/TranslationState",
        description: text(
          "Explicit state to store. When omitted, unchanged text keeps its state and changed text becomes translated.",
          "Empty text is always stored as untranslated. reviewed takes the right to review the language, and so does",
          "translated with the text of a reviewed translation as it is, which takes the approval back.",
        ),
      },
    },
  },
  TranslationUpsertResult: {
    type: "object",
    required: ["ok", "changed"],
    properties: {
      ok: OK_TRUE,
      changed: {
        type: "boolean",
        description: "false when the stored text and state already matched: nothing was written and no webhook fired.",
      },
    },
  },
  TranslationBatchItem: {
    type: "object",
    required: ["key", "language", "text"],
    properties: {
      key: schemaRef("KeyName"),
      namespace: schemaRef("Namespace"),
      language: schemaRef("LanguageTag"),
      text: {
        type: "string",
        maxLength: 100000,
        description: "ICU message text, checked as in PUT /translations. An empty string clears the translation.",
      },
    },
  },
  TranslationBatchRequest: {
    type: "object",
    required: ["items"],
    properties: {
      items: {
        ...arrayOf(schemaRef("TranslationBatchItem")),
        minItems: 1,
        maxItems: 500,
        description: text(
          "At most 500 items, in at most 10 combinations of language and namespace. When the same key, namespace",
          "and language appear more than once, the last item wins.",
        ),
      },
      tags: { ...TAGS_FIELD, description: "Tags for the keys that the request creates. Keys that exist keep theirs." },
    },
  },
  TranslationBatchResult: {
    type: "object",
    required: ["results", "auto_mt", "from_memory"],
    properties: {
      results: {
        ...arrayOf(schemaRef("ImportResult")),
        description: text(
          "Counters per language and namespace, in the order they first appear in items. A key created for",
          "several languages counts in created_keys once, in the first of them.",
        ),
      },
      auto_mt: {
        ...nullable({
          type: "object",
          required: ["queued_keys", "skipped_keys"],
          properties: {
            queued_keys: {
              ...COUNT,
              description: text(
                "Base-language keys whose text changed and that are machine translated in the background, into the",
                "languages where their translation is empty.",
              ),
            },
            skipped_keys: {
              ...COUNT,
              description: text(
                "Changed base-language keys left out: one request queues at most 40 texts, one per empty",
                "translation. Fill them in with POST /v1/projects/{slug}/translate.",
              ),
            },
          },
        }),
        description: text(
          "null when auto-MT does not apply: the project has auto_mt off, the instance has no Workers AI, the",
          "credential lacks the translate scope or the project has no other language.",
        ),
      },
      from_memory: {
        ...COUNT,
        description: text(
          "Empty translations that this request filled with what people approved for the same base text before (memory_fill",
          "of the project), at most 5,000. They are not among the counters of results.",
        ),
      },
    },
  },
  ReviewRequest: {
    type: "object",
    required: ["key", "language", "action"],
    properties: {
      key: schemaRef("KeyName"),
      namespace: schemaRef("Namespace"),
      language: schemaRef("LanguageTag"),
      action: {
        type: "string",
        enum: ["approve", "reject"],
        description: "approve sets the state to reviewed; reject sets it back to translated.",
      },
    },
  },
  ReviewResult: {
    type: "object",
    required: ["ok", "key", "language", "state"],
    properties: {
      ok: OK_TRUE,
      key: { type: "string" },
      language: { type: "string" },
      state: { type: "string", enum: ["reviewed", "translated"], description: "State after the review." },
    },
  },
  HistoryEntry: {
    type: "object",
    required: ["old_text", "new_text", "actor_type", "actor_name", "user", "context", "created_at"],
    properties: {
      old_text: { type: ["string", "null"], description: "Text before the change; null for the first write." },
      new_text: { type: "string", description: "Text after the change. Equals old_text for review decisions." },
      actor_type: {
        type: "string",
        enum: ["user", "api_key", "oauth_app", "machine", "memory"],
        description: text(
          "Who made the change: the user (signed in or with a PAT), a project API key, an app the user connected",
          "through OAuth (for example an AI agent over MCP), machine translation, or the translation memory.",
        ),
      },
      actor_name: {
        type: ["string", "null"],
        description: text(
          "For oauth_app, the app's name when it made the change, as the app registered it (not verified);",
          "kept after the app is disconnected. null for every other actor_type.",
        ),
      },
      user: {
        ...nullable({ type: "object", required: ["id", "name"], properties: { id: UUID, name: { type: "string" } } }),
        description: text(
          "For user, the person who made the change; once they have deleted their account, the name is Deleted",
          "account. null for every other actor_type, and for all of them when a project API key asks.",
        ),
      },
      context: { ...nullable(schemaRef("ReadingContext")), description: "What AI had read beside the base text when it wrote this one; null for every other text, and for one from before this was kept." },
      created_at: TIMESTAMP,
    },
  },

  // ----- QA -----
  QACode: {
    type: "string",
    enum: QA_CODES,
    description: text(
      "Errors by default. missing_placeholder and extra_placeholder: a {placeholder}, a plural variable or a placeholder",
      "of code (%1$s, %@, {{name}}) differs from the base text, in the text or in a form of a plural that stands for more than",
      "one number. malformed_text: braces, a plural or a select that no app can read. brace_mismatch: the braces do not match",
      "those of the base text. missing_plural_form and unknown_plural_form: a plural lacks a form that the language uses for",
      "whole numbers from 0 to 200, or has one that no language has. missing_tag and extra_tag: an HTML tag or an inline",
      "element of XLIFF differs from the base text. broken_tag: a tag that is not closed, not opened, or closed in the wrong",
      "order. too_long: longer than max_length of the key.",
      "Warnings by default. empty_target: the base text has no translation. trailing_space_mismatch: only one of the texts",
      "ends with a space. space_mismatch: spaces at the start, two in a row, or one that breaks where the base text has one",
      "that does not. untrimmed: a base text starts or ends with a space or a line break. line_mismatch: line breaks are",
      "missing or too many. case_mismatch: the first letter. missing_number: a number of the base text is not there.",
      "punctuation_mismatch: the mark at the end, by the rules of the language. bracket_mismatch and unbalanced_brackets:",
      "brackets against the base text, and within the text. symbol_mismatch: %, currency, arrows, emoji and the like.",
      "link_mismatch: a URL or an email address. repeated_word: the same word twice in a row. length_outlier: longer than 5",
      "times the base text plus 40 characters. glossary_term: a word of the glossary whose translation is not used.",
      "Words in the address of a link do not count, and in Markdown code only those that are never translated.",
      "spelling and grammar: what AI found when it was asked to read the text.",
    ),
  },
  QASeverity: { type: "string", enum: ["error", "warning", "off"], description: "error: it breaks the app or loses a part of the text. warning: worth a look. off: not checked." },
  QASeverities: {
    type: "object",
    description: "A severity for each code.",
    propertyNames: schemaRef("QACode"),
    additionalProperties: schemaRef("QASeverity"),
  },
  QASeverityChanges: {
    type: "object",
    propertyNames: schemaRef("QACode"),
    additionalProperties: nullable(schemaRef("QASeverity")),
  },
  QAIssue: {
    type: "object",
    required: ["code", "severity", "detail", "ignored"],
    properties: {
      code: schemaRef("QACode"),
      severity: { type: "string", enum: ["error", "warning"], description: "As the project, or the language, has it." },
      detail: { type: "string", description: "What is wrong, in a short sentence. Its words tell this finding from others of the same code." },
      form: { type: "string", description: "The form of a plural, or the case of a select, that it stands in." },
      at: {
        type: "array",
        items: COUNT,
        minItems: 2,
        maxItems: 2,
        description: "Where it stands in the text: from the first position to before the second, in UTF-16 units, as JavaScript counts them.",
      },
      fix: { type: "string", description: "The whole text with this finding put right, only where there is one right answer." },
      ignored: { type: "boolean", description: "true when somebody ignored it, which only ignored=1 lists." },
    },
  },
  QAKeyReport: {
    type: "object",
    required: ["key", "namespace", "tags", "language", "issues"],
    properties: {
      key: { type: "string" },
      namespace: { type: "string" },
      tags: TAG_LIST,
      language: { type: "string" },
      issues: { ...arrayOf(schemaRef("QAIssue")), minItems: 1 },
    },
  },
  QAReport: {
    type: "object",
    required: ["language", "data", "next_cursor"],
    properties: {
      language: { type: "string", description: "Tag of the checked language." },
      data: { ...arrayOf(schemaRef("QAKeyReport")), description: "Only keys with at least one issue." },
      next_cursor: {
        type: ["string", "null"],
        description: "Cursor for the keys after the last one checked; null once every key was checked.",
      },
    },
  },

  QAIgnoreRequest: {
    type: "object",
    required: ["key", "language", "code", "detail", "ignored"],
    properties: {
      key: schemaRef("KeyName"),
      namespace: schemaRef("Namespace"),
      language: schemaRef("LanguageTag"),
      code: schemaRef("QACode"),
      detail: { type: "string", minLength: 1, description: "detail of the finding, as the check says it." },
      ignored: { type: "boolean", description: "true puts the finding out of sight, false brings it back." },
    },
  },
  QAIgnored: {
    type: "object",
    required: ["ok", "namespace", "key", "language", "code", "detail", "ignored"],
    properties: {
      ok: OK_TRUE,
      namespace: { type: "string" },
      key: { type: "string" },
      language: { type: "string" },
      code: schemaRef("QACode"),
      detail: { type: "string" },
      ignored: { type: "boolean" },
    },
  },
  QAReadRequest: {
    type: "object",
    required: ["language"],
    properties: {
      language: { $ref: "#/components/schemas/LanguageTag", description: "The language whose texts AI reads; the base language too." },
      keys: { ...arrayOf(schemaRef("KeyReference")), minItems: 1, maxItems: 20, description: "Only the texts of these keys. Left out for every one." },
      namespace: { type: "string", maxLength: 200, description: "Only keys of this namespace." },
      tag: { type: "string", description: "Only keys that these tags pick, as in the tag parameter of the lists." },
      comments: COMMENTED,
      limit: { type: "integer", minimum: 1, maximum: 20, default: 20, description: "Texts to read in this request." },
      cursor: { type: ["string", "null"], description: "next_cursor of the answer before." },
      dry_run: { type: "boolean", default: false, description: "true reads nothing and says how many texts are unread and what they cost, whatever limit and cursor say." },
    },
  },
  QAReadResult: {
    type: "object",
    required: ["language", "read", "failed_keys", "data", "next_cursor", "mt_quota", "credits_spent", "credits"],
    properties: {
      language: { type: "string" },
      read: { ...COUNT, description: "Texts that this request read. Those that were read before, and have not changed since, are passed over." },
      failed_keys: {
        ...arrayOf(schemaRef("KeyReference")),
        description: "Keys whose texts got no answer from the model, or not in time. They cost nothing. The next page does not try them again: send them as keys.",
      },
      data: { ...arrayOf(schemaRef("QAKeyReport")), description: "What all checks find in the texts that this request read, for keys with at least one finding." },
      next_cursor: { type: ["string", "null"], description: "Cursor for the texts after these; null once every text was read." },
      mt_quota: { $ref: "#/components/schemas/TranslateResult/properties/mt_quota" },
      credits_spent: { ...NULLABLE_COUNT, description: "AI credits that this request took, one per word of the texts it read. null on an instance without plans." },
      credits: { $ref: "#/components/schemas/TranslateResult/properties/credits" },
    },
  },
  QAReadCost: {
    type: "object",
    required: ["language", "dry_run", "texts", "credits"],
    properties: {
      language: { type: "string" },
      dry_run: { type: "boolean", const: true },
      texts: { ...COUNT, description: "Texts that AI has not read as they are now." },
      credits: { ...NULLABLE_COUNT, description: "What reading all of them costs; null on an instance without plans." },
    },
  },
  ReadingContext: {
    type: "object",
    required: ["pictures", "near", "earlier", "memory", "note", "about", "description", "terms"],
    properties: {
      model: { type: ["string", "null"], description: "The model that had the last word on the text; null where none was asked, as the text has no words. A text of an older version has none." },
      pictures: { ...COUNT, description: "Screenshots of the key on which AI found the text." },
      near: { ...arrayOf({ type: "string" }), description: "Keys that stand right beside this one, at most three, whose texts AI read with it." },
      earlier: { type: "boolean", description: "Whether AI saw what the text was before it changed, and its translation." },
      memory: { ...COUNT, description: "Approved translations of the same text or of similar ones, at most two." },
      note: { type: "boolean", description: "Whether the language has a note." },
      about: { type: "boolean", description: "Whether the project says what its app is." },
      description: { type: "boolean", description: "Whether the key has a description." },
      terms: { ...COUNT, description: "Entries of the glossary that the text has." },
    },
  },

  // ----- translation memory -----
  MemoryMatch: {
    type: "object",
    required: ["source", "text", "score", "state", "updated_at", "from"],
    properties: {
      source: { type: "string", description: "The text in the base language that was translated then." },
      text: { type: "string", description: "Its translation." },
      score: { type: "number", minimum: 0.5, maximum: 1, description: "How alike source and the text asked about are. 1 only for the same text." },
      state: { type: "string", enum: ["translated", "reviewed"], description: "reviewed when somebody approved it. Entries of files count as approved." },
      updated_at: TIMESTAMP,
      from: {
        description: "Where it comes from: a string of a project, or a TMX file.",
        oneOf: [
          {
            type: "object",
            required: ["type", "project", "name", "namespace", "key"],
            properties: {
              type: { type: "string", const: "string" },
              project: { type: "string", description: "Slug of the project." },
              name: { type: "string", description: "Name of the project." },
              namespace: { type: "string" },
              key: { type: "string" },
            },
          },
          {
            type: "object",
            required: ["type", "name"],
            properties: { type: { type: "string", const: "file" }, name: { type: "string", description: "Name of the file." } },
          },
        ],
      },
    },
  },
  MemoryEntry: {
    type: "object",
    required: ["id", "source_language", "source", "language", "text", "file", "updated_at"],
    properties: {
      id: UUID,
      source_language: { type: "string" },
      source: { type: "string" },
      language: { type: "string", description: "Language of text." },
      text: { type: "string" },
      file: { type: "string", description: "Name of the file it came in." },
      updated_at: { ...TIMESTAMP, description: "When the file says it was changed, else when it was imported." },
    },
  },
  MemoryPage: {
    type: "object",
    required: ["data", "next_cursor", "total", "max"],
    properties: {
      data: { ...arrayOf(schemaRef("MemoryEntry")), description: "Newest first." },
      next_cursor: NEXT_CURSOR,
      total: { ...COUNT, description: "Entries that fit, on every page." },
      max: { ...COUNT, description: "How many entries an account may have." },
    },
  },
  MemoryImportRequest: {
    type: "object",
    required: ["data", "name"],
    properties: {
      data: { type: "string", minLength: 1, description: "The content of a TMX file, with at most 10,000 translations." },
      name: { type: "string", minLength: 1, maxLength: 200, description: "Name of the file, which its entries carry." },
      conflict: {
        type: "string",
        enum: ["keep", "replace"],
        default: "keep",
        description: "What becomes of an entry with the same source text and languages, but another translation: keep it, or replace it with that of the file.",
      },
      source_language: { type: "string", maxLength: 20, description: "Language that was translated from, for a file that does not say so." },
    },
  },
  MemoryImportResult: {
    type: "object",
    required: ["name", "added", "replaced", "kept", "unread", "unformatted", "total"],
    properties: {
      name: { type: "string" },
      added: COUNT,
      replaced: COUNT,
      kept: { ...COUNT, description: "Entries that were there already, with the same translation or with another one that stayed." },
      unread: {
        type: "array",
        description: "What was left out, by reason. A reason goes on after the word it, such as: has no translation.",
        items: { type: "object", required: ["reason", "count"], properties: { reason: { type: "string" }, count: COUNT } },
      },
      unformatted: { ...COUNT, description: "Texts that lost their formatting, since the file does not hold its code." },
      total: { ...COUNT, description: "Entries that the account has now." },
    },
  },
  MemoryDeleteRequest: {
    type: "object",
    description: "Exactly one of the two.",
    oneOf: [{ required: ["ids"] }, { required: ["all"] }],
    properties: {
      ids: { ...arrayOf({ type: "string" }), minItems: 1, maxItems: 500, description: "IDs of entries. One that is not there is passed over." },
      all: { type: "boolean", const: true, description: "Every entry of the account." },
    },
  },
  MemoryDeleted: { type: "object", required: ["deleted"], properties: { deleted: { ...COUNT, description: "Entries that went." } } },

  // ----- import, export, machine translation -----
  FileFormat: {
    type: "string",
    enum: [...FORMAT_IDS],
    description: text(
      "json: nested objects, keys joined with dots. A key that begins others (nav, nav.map) stands beside them.",
      "flat-json: one object mapping key to text.",
      "i18next: JSON of i18next, with {{name}} and plurals in keys such as item_one and item_other.",
      "yaml: nested YAML. flat-yaml: one key to a line.",
      "rails-yaml: YAML of Ruby on Rails, with the language as the root, %{name} and plurals as maps of one and other.",
      "properties: a Java .properties file. The comment above a string is its description.",
      "resx: a .NET .resx file. The comment of a string is its description.",
      "csv: a header row key,text for one language, or key, then namespace and description where there are any,",
      "and a column for each language tag. xlsx: the same columns in an Excel workbook, in base64 in JSON.",
      "po: gettext catalog where msgid is the key and msgstr the text. An entry with a msgctxt has the key",
      "msgctxt, the sign U+2404 and msgid, such as menu\u2404Open. msgid_plural is one ICU plural message. Fuzzy",
      "entries are left out. A file with a broken line is refused with 400, which names the line.",
      "xliff: XLIFF 1.2 trans-units whose id is the key, with the base-language text as source. Inline elements",
      "such as <x id=\"1\"/> stay in the text. A unit without a target is left out, except in the base language,",
      "where its source is the text. maxwidth with size-unit=\"char\" is the length limit of the string. XLIFF 2.x is",
      "refused with 400.",
      "apple-xliff: the XLIFF that Xcode exports for each language.",
      "android-xml: strings.xml, with <string>, <plurals> and <string-array>, whose items have the keys name[0], name[1].",
      "compose-xml: strings.xml of Compose Multiplatform.",
      "ios-strings: a .strings file. ios-stringsdict: a .stringsdict file, whose variables are ICU plurals.",
      "xcstrings: an Xcode string catalog, one file for every language.",
      "arb: a Flutter .arb file. On import, the description in @key goes to a key that has none.",
      "Plurals are ICU messages here, whatever the file: {count, plural, one {%d file} other {%d files}}.",
    ),
  },
  ImportRequest: {
    type: "object",
    required: ["data"],
    properties: {
      language: {
        $ref: "#/components/schemas/LanguageTag",
        description: text(
          "Language the texts are written in; it must exist in the project. Required, except for a dry run on a",
          "csv, xlsx or xcstrings file, which then only tells the languages of the file.",
        ),
      },
      format: { $ref: "#/components/schemas/FileFormat", description: "Required, unless file_name tells it. When both are there, format counts." },
      file_name: {
        type: "string",
        maxLength: 1000,
        description: text(
          "Name of the file, with or without its folders. Where format is left out, its extension and the content tell",
          "the format, and the answer says which one it is. A name that tells nothing gets 400 with details.field format.",
        ),
        examples: ["config/locales/vi.yml"],
      },
      namespace: {
        $ref: "#/components/schemas/Namespace",
        description: "Namespace of the keys. In a csv or xlsx file with a namespace column, the one of the row counts.",
      },
      data: {
        type: ["object", "string"],
        description: text(
          "File content. json and flat-json: a JSON object (or the same object serialized as a string) whose values",
          "are strings (json also allows nested objects). i18next, arb and xcstrings: the raw file text or the JSON object.",
          "xlsx: the file in base64. Every other format: the raw file text. At most 10 MB, and a key has at most 500 characters.",
          "A file with more than 2000 distinct keys goes in part by part, with offset.",
        ),
      },
      offset: {
        type: "integer",
        minimum: 0,
        description: text(
          "Imports a part of the file, from this string on: 0 first, then next_offset of each answer with the same",
          "file, until that is null. A part has at most 500 strings, and 2000 in a dry run. Without it, a file with",
          "more than 2000 distinct keys is refused with 400.",
        ),
      },
      only_missing: {
        type: "boolean",
        default: false,
        description: text(
          "true writes only texts that are missing or empty in this language and keeps every other one, also",
          "one that is saved while the import runs. The answer counts them in kept.",
        ),
      },
      tags: { ...TAGS_FIELD, description: "Tags for the keys that the import creates. Keys that exist keep theirs." },
      create_keys: {
        type: "boolean",
        default: true,
        description: "false passes over entries whose key does not exist in the namespace. The answer counts them in skipped.",
      },
      dry_run: {
        type: "boolean",
        default: false,
        description: text(
          "true writes nothing and fires no webhook. The answer tells what the import would do, with the keys only",
          "the file has (new_keys) and those only the namespace has (absent_keys). Needs the read scope as well.",
        ),
      },
    },
  },
  ImportResult: {
    type: "object",
    required: ["language", "namespace", "total_entries", "created_keys", "inserted", "updated", "unchanged"],
    properties: {
      language: { type: "string" },
      namespace: { type: "string" },
      format: { $ref: "#/components/schemas/FileFormat", description: "On the import of a file: the format it was read as." },
      total_entries: { ...COUNT, description: "Distinct keys found in the file, also when offset imports a part of it." },
      created_keys: { ...COUNT, description: "Keys that did not exist and were created." },
      inserted: { ...COUNT, description: "Translations that did not exist in this language." },
      updated: { ...COUNT, description: "Existing translations whose text or state changed." },
      unchanged: { ...COUNT, description: "Existing translations left as they were." },
      kept: { ...COUNT, description: "With only_missing: texts that differ from the file and were left alone." },
      skipped: { ...COUNT, description: "With create_keys false: entries passed over because their key does not exist." },
      next_offset: { ...NULLABLE_COUNT, description: "With offset: where the next part starts; null when the whole file is in." },
      dry_run: { type: "boolean", const: true, description: "Present on a dry run: nothing was written." },
      file_languages: schemaRef("FileLanguages"),
      new_keys: {
        ...arrayOf({ type: "string" }),
        description: "With dry_run: keys of the file, or with offset of this part of it, that the namespace does not have.",
      },
      absent_keys: { ...arrayOf({ type: "string" }), description: "With dry_run: keys of the namespace that the whole file does not have." },
      left_out: {
        ...arrayOf(schemaRef("LeftOut")),
        description: text(
          "Strings of the file that did not go in, each with the reason, such as a text that is not translated yet or",
          "one that the format says in a way ICU cannot. The rest was imported, and the project keeps what it has for",
          "these. With offset, only the answer to the first part names them. Absent for json, flat-json and csv when",
          "there are none.",
        ),
      },
    },
  },
  FileLanguages: {
    type: ["array", "null"],
    description: "With dry_run: the languages that a csv, xlsx or xcstrings file has. null for the formats that hold one language.",
    items: {
      type: "object",
      required: ["tag", "language"],
      properties: {
        tag: { type: "string", description: "The language as the file writes it." },
        language: { type: ["string", "null"], description: "The project's tag for it; null when the project does not have it." },
      },
    },
  },
  FileContents: {
    type: "object",
    required: ["dry_run", "format", "file_languages", "total_entries"],
    description: "What a dry run without language tells about a csv, xlsx or xcstrings file.",
    properties: {
      dry_run: { type: "boolean", const: true },
      format: schemaRef("FileFormat"),
      file_languages: schemaRef("FileLanguages"),
      total_entries: { ...COUNT, description: "Distinct keys found in the file." },
    },
  },
  LeftOut: {
    type: "object",
    required: ["key", "language", "reason"],
    properties: {
      key: { type: "string" },
      language: { type: "string" },
      reason: { type: "string", description: "Why the other side cannot hold the string, in a few words." },
    },
  },
  ExportRequest: {
    type: "object",
    required: ["format"],
    properties: {
      format: schemaRef("FileFormat"),
      language: {
        anyOf: [schemaRef("LanguageTag"), { ...arrayOf(schemaRef("LanguageTag")), minItems: 1, maxItems: 500 }],
        description: text(
          "One language. A csv, xlsx or xcstrings file can have several: a list of tags, or every language of the",
          "project when this is left out. The other formats require it. A csv file of one tag has the columns key,text,",
          "unless data has a column for each language.",
        ),
      },
      namespace: {
        $ref: "#/components/schemas/Namespace",
        description: "Without it, all namespaces are merged; of keys with the same name, the one in default counts.",
      },
      tag: { type: "string", description: "Only keys that the tags pick, as in the tag parameter of the lists.", examples: ["release-2,-old"] },
      state: {
        type: "string",
        description: "Only texts in this state, or in one of several with commas between.",
        examples: ["reviewed"],
      },
      comments: COMMENTED,
      keys: { ...arrayOf(schemaRef("KeyReference")), minItems: 1, maxItems: 2000, description: "Only these keys." },
      data: {
        type: ["object", "string"],
        description: text(
          "The file as it is now, for any format: its text, for xlsx the file in base64, and for the formats that are",
          "JSON also the object. Only the texts that differ change in it. Without it a new file is written. At most 10 MB.",
        ),
      },
      source: {
        type: ["object", "string"],
        description: text(
          "Goes with data. The file of the base language, when data is in another one. A translation whose key neither",
          "that file nor the project has is taken out of data. Not used for csv, xlsx and xcstrings, which hold every language.",
        ),
      },
    },
  },
  ExportResult: {
    type: "object",
    required: ["format", "language", "namespace", "encoding", "data", "total_entries", "left_out"],
    properties: {
      format: schemaRef("FileFormat"),
      language: {
        anyOf: [{ type: ["string", "null"] }, arrayOf({ type: "string" })],
        description: "The tag, or the list of them, that was asked for; null when the file holds every language.",
      },
      namespace: { type: ["string", "null"], description: "null when all namespaces were merged." },
      encoding: { type: "string", enum: ["text", "base64"], description: "How data holds the file: base64 for xlsx, text for the others." },
      data: { type: "string", description: "The file with the project's texts in it." },
      total_entries: { ...COUNT, description: "The project's texts that the file holds." },
      left_out: {
        ...arrayOf(schemaRef("LeftOut")),
        description: "Texts of the project that the file has no place for. What the file has for them stays as it is.",
      },
    },
  },
  TranslateRequest: {
    type: "object",
    required: ["language"],
    properties: {
      language: {
        $ref: "#/components/schemas/LanguageTag",
        description: "Target language; it must not be the base language.",
      },
      namespace: schemaRef("Namespace"),
      keys: {
        ...arrayOf(schemaRef("KeyName")),
        maxItems: 100,
        description: text(
          "Translate only these keys of the namespace, even when they already have text (it is overwritten, unless",
          "only_missing is true).",
          "Keys without base text are skipped, limit still applies and only the first 100 entries are used.",
          "Any entry that is not a string returns 400. Omit (or send null) to translate keys whose target text",
          "is missing.",
        ),
      },
      only_missing: { type: "boolean", default: false, description: "With keys: true leaves out those that have a text. Without keys only missing texts are filled in any case." },
      operation: {
        type: "string",
        description: text(
          "operation of an earlier answer, to add to that one, so that all of it is taken back together. It can hold",
          "several languages and namespaces.",
        ),
      },
      skip_keys: {
        ...arrayOf(schemaRef("KeyName")),
        maxItems: 1000,
        description: text(
          "Keys to pass over. Keys that failed stay missing and come first again in the next call: send the",
          "failed_keys of the calls before, so that the keys after them get their turn.",
        ),
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 100,
        default: 50,
        description: "Maximum number of keys translated by this call.",
      },
    },
  },
  TranslateResult: {
    type: "object",
    required: [
      "language",
      "namespace",
      "translated",
      "from_memory",
      "failed_keys",
      "deferred_keys",
      "remaining_missing",
      "operation",
      "mt_quota",
      "credits",
    ],
    properties: {
      language: { type: "string" },
      namespace: { type: "string" },
      translated: { ...COUNT, description: "Translations written by this call, with those from the memory." },
      from_memory: { ...COUNT, description: "Those of translated that people approved for the same base text before. They cost no credits and no characters." },
      failed_keys: { ...arrayOf({ type: "string" }), description: "Keys the model gave no answer for that an app could show, for example because it lost a placeholder. Nothing is stored for them." },
      deferred_keys: {
        ...arrayOf({ type: "string" }),
        description: text(
          "Keys this call left untranslated because their base text did not fit what is left of today's machine",
          "translation limit (mt_quota), or, on an instance with plans, the AI credits the project's owner has",
          "left (credits). They can be translated after mt_quota.resets_at, or once the owner has more credits.",
          "When translated and from_memory are the same, AI did nothing in this call: the next one says why.",
        ),
      },
      remaining_missing: {
        ...COUNT,
        description: "Keys of the namespace that have base text but still no target text. Call again until only keys that failed are left.",
      },
      operation: {
        type: ["string", "null"],
        format: "uuid",
        description: "What this call wrote, which can be taken back for 24 hours. null when nothing was written and none was sent.",
      },
      mt_quota: {
        type: "object",
        description: text(
          "The daily limit on machine translation after this call, in characters of source text sent to the model",
          "today (UTC). A call where the model reads much more than the texts, such as one short text with a long",
          "description, counts for more. There are two, one for the account that owns the project and one for the whole instance: this",
          "is the one with less left. Once used reaches limit, calls get 429 quota_exceeded until resets_at.",
        ),
        required: ["limit", "used", "resets_at"],
        properties: {
          limit: { ...COUNT, description: "Characters allowed per UTC day (ACCOUNT_MT_DAILY_CHAR_LIMIT or MT_DAILY_CHAR_LIMIT)." },
          used: { ...COUNT, description: "Characters counted today." },
          resets_at: { ...TIMESTAMP, description: "The next 00:00 UTC." },
        },
      },
      credits: {
        description: text(
          "The AI credits of the project owner's account after this call, on an instance with plans (null on an",
          "instance without them). A string costs one credit per word of its base text; credits of strings that",
          "failed or could not be stored are given back.",
        ),
        anyOf: [
          {
            type: "object",
            required: ["plan", "purchased", "period_end"],
            properties: {
              plan: {
                type: ["integer", "null"],
                minimum: 0,
                description: "Credits left of the plan's allowance this month; null when the plan's credits are unlimited.",
              },
              purchased: { ...COUNT, description: "Credits left that never expire: bought ones and those an account starts with. They are spent after the plan's." },
              period_end: { ...TIMESTAMP, description: "When the plan's credits renew." },
            },
          },
          { type: "null" },
        ],
      },
    },
  },

  // ----- screenshots -----
  Screenshot: {
    type: "object",
    required: ["id", "filename", "content_type", "size", "seen", "created_at"],
    properties: {
      id: UUID,
      filename: { type: "string" },
      content_type: { type: "string", enum: SCREENSHOT_TYPES },
      size: { ...COUNT, description: "Size in bytes." },
      seen: {
        type: ["string", "null"],
        description: "What AI sees of the text on the picture, in one or two English sentences, for its translations. null until it looked, and empty when the text is not on it.",
      },
      created_at: TIMESTAMP,
    },
  },
  ScreenshotCreated: {
    type: "object",
    required: ["id", "key", "namespace", "filename", "content_type", "size", "seen"],
    properties: {
      id: UUID,
      key: { type: "string" },
      namespace: { type: "string" },
      filename: { type: "string" },
      content_type: { type: "string", enum: SCREENSHOT_TYPES },
      size: { ...COUNT, description: "Size in bytes." },
      seen: { type: "null", description: "AI has not looked at it yet." },
    },
  },

  // ----- webhooks -----
  WebhookEvent: {
    type: "string",
    enum: [
      "key.created",
      "key.updated",
      "key.deleted",
      "key.restored",
      "translation.updated",
      "bulk.completed",
      "import.completed",
      "translate.completed",
      "comment.created",
      "comment.resolved",
      "delivery.published",
    ],
    description: text(
      "key.created, key.updated and key.deleted: key changes.",
      "key.restored: keys came back from the trash.",
      "translation.updated: a translation text or state changed (also for review decisions and auto-MT).",
      "bulk.completed: a bulk action, taking one back, or the memory changed something. It comes once for each request,",
      "and in place of an event for each text; deleted keys are announced with key.deleted too.",
      "import.completed: an import finished (sent even when nothing changed).",
      "translate.completed: a machine translation call wrote at least one text.",
      "comment.created: somebody began a thread or answered in one. comment.resolved: a thread was closed.",
      "delivery.published: the address of a delivery shows another version, a new one or an older one that was brought back.",
    ),
  },
  Webhook: {
    type: "object",
    required: ["id", "url", "events", "active", "created_at", "paused"],
    properties: {
      id: UUID,
      url: { type: "string", format: "uri" },
      events: arrayOf(schemaRef("WebhookEvent")),
      active: { type: "boolean", description: "true when deliveries are enabled." },
      created_at: TIMESTAMP,
      created_by: {
        ...CREATED_BY,
        description: text(
          "The member of the owner's team who created it, or who last pointed it at a new URL (PATCH with a",
          "different url); null when that was the owner, or when it is older than creators being recorded.",
          "Only people see it: the field is left out when a project API key lists the webhooks.",
        ),
      },
      paused: pausedProperty(
        "webhook",
        "Meanwhile nothing is delivered to it, even when active, and a test delivery gets 409 conflict.",
      ),
    },
  },
  WebhookCreateRequest: {
    type: "object",
    required: ["url", "events"],
    properties: {
      url: {
        type: "string",
        format: "uri",
        maxLength: 1000,
        description: text(
          "http or https URL that receives POST requests. Link-local addresses (169.254.x.x and fe80::/10) are",
          "rejected; localhost and IP literals that are not on the public internet, such as loopback, private and",
          "shared ones, are accepted only when this instance itself runs on localhost. An IPv4 address inside an IPv6",
          "one ([::ffff:127.0.0.1]) counts as that IPv4 address. Stored and",
          "returned normalized, as the URL standard serializes it: spaces around it removed, the scheme and host in",
          "lower case, and a path of / when it has none (https://Example.com becomes https://example.com/). The",
          "1000-character limit applies to the normalized form too, in which characters such as spaces within it and",
          "non-ASCII letters are percent-encoded: a shorter URL that grows past it once encoded is refused with 400",
          "validation.",
        ),
      },
      events: {
        description: "Events to deliver, as an array or as a comma-separated string.",
        oneOf: [
          { ...arrayOf(schemaRef("WebhookEvent")), minItems: 1 },
          { type: "string", minLength: 1, examples: ["key.created,translation.updated"] },
        ],
      },
      secret: {
        type: "string",
        minLength: 1,
        description: "HMAC signing secret. Generated (whsec_ followed by 32 hex characters) when omitted.",
      },
    },
  },
  WebhookCreated: {
    type: "object",
    required: ["id", "url", "events", "active", "secret"],
    properties: {
      id: UUID,
      url: { type: "string", format: "uri" },
      events: arrayOf(schemaRef("WebhookEvent")),
      active: OK_TRUE,
      secret: { type: "string", description: "Signing secret. It is shown only in this response." },
    },
  },
  WebhookUpdateRequest: {
    type: "object",
    properties: {
      url: {
        type: "string",
        format: "uri",
        maxLength: 1000,
        description: text(
          "New target URL, same rules as on creation, and stored normalized the same way. Omitted or empty keeps the",
          "stored URL. One that is the stored URL once normalized points the webhook at the same address, so it",
          "leaves the creator as it is.",
        ),
      },
      events: {
        description: "New event list, as an array or as a comma-separated string. Omitted keeps the current list.",
        oneOf: [{ ...arrayOf(schemaRef("WebhookEvent")), minItems: 1 }, { type: "string", minLength: 1 }],
      },
      active: { type: "boolean", description: "false pauses deliveries; true resumes them. Omitted keeps the current flag." },
    },
  },
  WebhookDelivery: {
    type: "object",
    required: ["id", "event", "status", "error", "created_at"],
    properties: {
      id: UUID,
      event: { anyOf: [schemaRef("WebhookEvent"), { type: "string", const: "test" }] },
      status: { type: ["integer", "null"], description: "HTTP status returned by the receiver; null on network error." },
      error: { type: ["string", "null"], description: "Network error message; null when a response arrived." },
      created_at: TIMESTAMP,
    },
  },
  WebhookTestResult: {
    type: "object",
    required: ["ok", "status", "error"],
    properties: {
      ok: { type: "boolean", description: "true when the receiver answered, whatever its HTTP status." },
      status: { type: ["integer", "null"] },
      error: { type: ["string", "null"] },
    },
  },
  WebhookPayload: {
    type: "object",
    required: ["event", "project", "data", "at"],
    properties: {
      event: { anyOf: [schemaRef("WebhookEvent"), { type: "string", const: "test" }] },
      project: { type: "string", description: "Project slug." },
      data: {
        type: "object",
        description: text(
          "Event fields. key.created: key, namespace, description. key.updated: key, namespace, previous_key,",
          "previous_namespace. key.deleted: key, namespace; for keys deleted together in one request, namespace and",
          "keys, an array of their names. key.restored: keys, an array of { namespace, key } with the names they have",
          "now. translation.updated: key, namespace, language, text, state",
          "and, for review decisions, review (approve or reject). bulk.completed: action (that of the BulkRequest, or",
          "undo), operation, languages (null for an action on keys), matched and changed; for empty translations that a",
          "batch filled from the memory, action is memory and operation is null. import.completed: the",
          "ImportResult.",
          "translate.completed: the TranslateResult. comment.created: id, thread (the id of its first comment), namespace,",
          "key, language (null for the key as a whole) and text. comment.resolved: thread, namespace, key, language. The",
          "people named in the text are @someone. delivery.published: id, name and version, the one at the address now. test: message.",
        ),
      },
      at: TIMESTAMP,
    },
  },

  // ----- comments and notifications -----
  Mention: {
    type: "object",
    required: ["name", "start", "end"],
    description: "Somebody who is named in the text, and where: from start to end, in UTF-16 units, with the @.",
    properties: {
      user_id: { type: ["string", "null"], format: "uuid", description: "null for somebody who is not in the project any more. Not there when a project API key asks." },
      name: { type: ["string", "null"], description: "Their name as it is now. null when a project API key asks." },
      start: COUNT,
      end: COUNT,
    },
  },
  Comment: {
    type: "object",
    required: ["id", "by", "yours", "text", "mentions", "created_at", "edited_at"],
    properties: {
      id: UUID,
      by: schemaRef("DoneBy"),
      yours: { type: "boolean", description: "Whether the caller wrote it, and so may change and delete it." },
      text: {
        type: "string",
        description: text(
          "Plain text; line breaks stay. The names in it are those that people have now, and @someone when a project",
          "API key asks. Empty for the first comment of a thread that was deleted while there are answers.",
        ),
      },
      mentions: arrayOf(schemaRef("Mention")),
      created_at: TIMESTAMP,
      edited_at: NULLABLE_TIMESTAMP,
    },
  },
  CommentThread: {
    type: "object",
    required: ["id", "namespace", "key", "language", "resolved_at", "resolved_by", "comments"],
    properties: {
      id: { ...UUID, description: "The id of its first comment." },
      namespace: { type: "string" },
      key: { type: "string" },
      language: { type: ["string", "null"], description: "The language it is about; null for the key as a whole." },
      resolved_at: { ...NULLABLE_TIMESTAMP, description: "When it was closed; null while it is open." },
      resolved_by: nullable(schemaRef("DoneBy")),
      comments: { ...arrayOf(schemaRef("Comment")), minItems: 1, description: `The first comment and at most ${MAX_ANSWERS} answers, oldest first.` },
    },
  },
  CommentPage: {
    type: "object",
    required: ["data", "next_cursor"],
    properties: { data: arrayOf(schemaRef("CommentThread")), next_cursor: NEXT_CURSOR },
  },
  CommentRequest: {
    type: "object",
    required: ["text"],
    oneOf: [{ required: ["key"] }, { required: ["thread"] }],
    description: "A new thread about a key, or with thread an answer in one, which takes no key, namespace and language.",
    properties: {
      key: schemaRef("KeyName"),
      namespace: schemaRef("Namespace"),
      language: { $ref: "#/components/schemas/LanguageTag", description: "The language that the thread is about. Left out for the key as a whole." },
      thread: { type: "string", description: "The id of a comment: the answer goes into its thread." },
      text: {
        type: "string",
        minLength: 1,
        maxLength: COMMENT_MAX_LENGTH,
        description: text(
          "Plain text. @ and the name of somebody in the project names them, and so does @ and their email address if",
          `the caller owns the project. A comment names at most ${MAX_MENTIONS} people, and a project API key names nobody.`,
        ),
      },
      mentions: {
        ...arrayOf({ type: "string" }),
        maxItems: 100,
        description: "Only for a name in the text that several people have: the user_id of the ones who are meant, in the order they are named (GET /v1/projects/{slug}/members).",
      },
    },
  },
  CommentWritten: {
    type: "object",
    required: ["id", "thread", "not_found"],
    properties: {
      id: { ...UUID, description: "The comment." },
      thread: { ...nullable(schemaRef("CommentThread")), description: "The thread as it is now; null when it was deleted meanwhile." },
      not_found: {
        ...arrayOf({ type: "string" }),
        description: "The names in the text, each with its @, that no person of the project has, or several. They stay plain text, and nobody is told.",
      },
    },
  },
  CommentUpdateRequest: {
    type: "object",
    oneOf: [{ required: ["text"] }, { required: ["resolved"] }],
    properties: {
      text: { $ref: "#/components/schemas/CommentRequest/properties/text", description: "The new text, for a comment that the caller wrote." },
      mentions: { $ref: "#/components/schemas/CommentRequest/properties/mentions" },
      resolved: { type: "boolean", description: "true closes the thread, false opens it again. Only with the id of its first comment." },
    },
  },
  CommentUpdated: {
    type: "object",
    required: ["id", "thread"],
    properties: {
      id: UUID,
      thread: schemaRef("CommentThread"),
      not_found: { $ref: "#/components/schemas/CommentWritten/properties/not_found", description: "With text: as for a new comment." },
    },
  },
  CommentDeleted: {
    type: "object",
    required: ["ok", "thread"],
    properties: { ok: OK_TRUE, thread: { ...nullable(schemaRef("CommentThread")), description: "What is left of the thread; null when it is gone." } },
  },
  CommentNotification: {
    type: "object",
    required: ["id", "kind", "project", "namespace", "key", "language", "thread", "by", "text", "mentions", "created_at", "read_at"],
    properties: {
      id: { ...UUID, description: "The id of the comment." },
      kind: {
        type: "string",
        enum: ["mention", "reply", "comment"],
        description: "mention: it names the caller. reply: it is an answer in a thread that the caller wrote in. comment: somebody began a thread in a project that the caller owns, or about a text that they wrote or approved last.",
      },
      project: PROJECT_NAME,
      namespace: { type: "string" },
      key: { type: "string" },
      language: { type: ["string", "null"] },
      thread: UUID,
      by: schemaRef("DoneBy"),
      text: { type: "string", description: "The text of the comment, with the names that people have now." },
      mentions: arrayOf(schemaRef("Mention")),
      created_at: TIMESTAMP,
      read_at: NULLABLE_TIMESTAMP,
    },
  },
  StringsNotification: {
    type: "object",
    required: ["id", "kind", "project", "waiting", "count", "languages", "created_at", "read_at"],
    properties: {
      id: { type: "string", examples: [`strings:${PROJECT_ID}:translate`] },
      kind: { type: "string", const: "strings" },
      project: PROJECT_NAME,
      waiting: { type: "string", enum: ["translate", "review"], description: "translate: texts that are empty. review: texts to approve." },
      count: { ...COUNT, description: "How many wait in the languages that the caller works in." },
      languages: arrayOf({ type: "object", required: ["language", "count"], properties: { language: { type: "string" }, count: COUNT } }),
      created_at: { type: "null" },
      read_at: { ...NULLABLE_TIMESTAMP, description: "It is new again once more of them wait." },
    },
  },
  InviteNotification: {
    type: "object",
    required: ["id", "kind", "invite", "by", "projects", "created_at", "read_at"],
    properties: {
      id: { type: "string", examples: [`invite:${INVITE_ID}`] },
      kind: { type: "string", const: "invite" },
      invite: { ...UUID, description: "The id of the invite, as in GET /v1/invites." },
      by: schemaRef("DoneBy"),
      projects: arrayOf(PROJECT_NAME),
      created_at: TIMESTAMP,
      read_at: NULLABLE_TIMESTAMP,
    },
  },
  NotificationPage: {
    type: "object",
    required: ["data", "unread", "next_cursor"],
    properties: {
      data: arrayOf({ oneOf: [schemaRef("CommentNotification"), schemaRef("StringsNotification"), schemaRef("InviteNotification")] }),
      unread: { ...COUNT, description: "All that the caller has not read, whatever the page and the filter." },
      next_cursor: NEXT_CURSOR,
    },
  },
  NotificationsReadRequest: {
    type: "object",
    description: "Either ids or all.",
    oneOf: [{ required: ["ids"] }, { required: ["all"] }],
    properties: {
      ids: { ...arrayOf({ type: "string" }), maxItems: 500, description: "The id of each. One that is not there is passed over." },
      all: OK_TRUE,
      until: {
        ...TIMESTAMP,
        description: "With all: only what came up to this time, in UTC or with an offset. Texts that wait have no time and are read either way. They are new again once there are more.",
      },
    },
  },
  NotificationSettings: {
    type: "object",
    required: ["email", "email_status", "projects"],
    properties: {
      email: {
        type: "object",
        required: ["mention", "reply", "guide", "news"],
        properties: {
          mention: { type: "boolean", description: "An email when somebody names the caller." },
          reply: { type: "boolean", description: "An email for an answer in a thread that the caller wrote in." },
          guide: { type: "boolean", description: "The few emails that help somebody who is new to start. On until the caller turns them off." },
          news: { type: "boolean", description: "News of locodeck and offers. Off until the caller asks for them." },
        },
      },
      email_status: {
        type: "string",
        enum: ["on", "unconfirmed", "unavailable"],
        description: "Whether the emails about comments reach the caller. unconfirmed: nobody has shown yet that the address is theirs, which signing in with a login code or resetting the password does. unavailable: this instance sends none.",
      },
      projects: {
        type: "object",
        description: "Every project of the caller by its slug: all, or none for one whose comments they do not want to hear of.",
        additionalProperties: { type: "string", enum: ["all", "none"] },
      },
    },
  },
  NotificationSettingsRequest: {
    type: "object",
    additionalProperties: false,
    minProperties: 1,
    description: "What is left out stays as it is.",
    properties: {
      email: { type: "object", additionalProperties: false, properties: { mention: { type: "boolean" }, reply: { type: "boolean" }, guide: { type: "boolean" }, news: { type: "boolean" } } },
      projects: { type: "object", additionalProperties: { type: "string", enum: ["all", "none"] } },
    },
  },

  // ----- deliveries and sites -----
  Delivery: {
    type: "object",
    required: [
      "id", "name", "url", "format", "extension", "languages", "namespaces", "tag", "state", "automatic", "version", "live_version", "held", "pending", "waits_until",
      "published_at", "files", "strings", "bytes", "missing_strings", "missing", "error", "created_at",
    ],
    properties: {
      id: UUID,
      name: { type: "string" },
      url: {
        type: "string",
        format: "uri",
        description: "The address. A file is at <url>/<language>.<extension>, and at <url>/<namespace>/<language>.<extension> for a namespace other than default. <url>/index.json has the version and the names of all files.",
      },
      format: { type: "string", enum: DELIVERY_FORMATS },
      extension: { type: "string", description: "Of the files, without a dot." },
      languages: { type: ["array", "null"], items: { type: "string" }, description: "The languages it has; null for every one, also one that is added later." },
      namespaces: { type: ["array", "null"], items: { type: "string" }, description: "The namespaces it has; null for every one, also one that is added later." },
      tag: { type: ["string", "null"], description: "The tags that pick its keys, as in the tag parameter of the lists; null for every key." },
      state: { type: "string", description: "The states of the texts it has, with commas between.", examples: ["translated,reviewed", "reviewed"] },
      automatic: { type: "boolean", description: "Whether a change is published by itself." },
      version: { ...COUNT, description: "The newest version." },
      live_version: { ...COUNT, description: "The version at the address." },
      held: { type: "boolean", description: "An older version was brought back, and nothing is published until somebody does it." },
      pending: { type: "boolean", description: "Whether something changed since the newest version." },
      waits_until: { ...NULLABLE_TIMESTAMP, description: "When these changes go out, on a day when the deliveries of the account have read so much that they do so every 15 minutes only; null otherwise." },
      published_at: { ...NULLABLE_TIMESTAMP, description: "When the address began to show the version it has." },
      files: { ...COUNT, description: "Files of the version at the address." },
      strings: { ...COUNT, description: "Texts in these files, each language counted." },
      bytes: { ...COUNT, description: "Size of these files." },
      missing_strings: { ...COUNT, description: "Texts that the newest version does not have, as the format cannot hold them, or as it shows the text of the base language beside them and that one is in another state." },
      missing: {
        ...arrayOf({
          type: "object",
          required: ["namespace", "key", "language", "reason"],
          properties: { namespace: { type: "string" }, key: { type: "string" }, language: { type: "string" }, reason: { type: "string" } },
        }),
        maxItems: 20,
        description: "The first of them, with the reason.",
      },
      error: { type: ["string", "null"], description: "Why the last publishing by itself or after a change of the delivery failed; null when it did not. The address keeps the version it had." },
      created_at: TIMESTAMP,
    },
  },
  DeliveryCreateRequest: {
    type: "object",
    description: "Every field can be left out. {} is all texts of the project as JSON.",
    properties: {
      name: { type: "string", minLength: 1, maxLength: 100, default: "Website", description: "What people call it." },
      format: { type: "string", enum: DELIVERY_FORMATS, default: "json", description: "A format that holds one language in a file." },
      languages: { ...nullable({ ...arrayOf(schemaRef("LanguageTag")), minItems: 1 }), description: "Only these languages of the project; null for every one. A file in xliff or apple-xliff has the texts of the base language beside each translation, also when the base language is not among these. One in po has them for plurals." },
      namespaces: { ...nullable({ ...arrayOf(schemaRef("Namespace")), minItems: 1, maxItems: 200 }), description: "Only keys of these namespaces; null for every one." },
      tag: { type: ["string", "null"], maxLength: 1000, description: "Only keys that these tags pick, as in the tag parameter of the lists; null or empty for every key." },
      state: {
        type: "string",
        default: "translated,reviewed",
        description: "Only texts in these states: translated, reviewed or both with a comma between. It goes for the base language too, whose texts are seldom approved. In a format that shows the text of the base language beside a translation, a translation whose base text is in another state is left out and named in missing.",
      },
      automatic: { type: "boolean", default: true, description: "false publishes only when somebody asks for it." },
    },
  },
  DeliveryUpdateRequest: {
    type: "object",
    description: "What is left out stays as it is.",
    properties: {
      ...Object.fromEntries(
        ["name", "format", "languages", "namespaces", "tag", "state", "automatic"].map((field) => [field, { $ref: `#/components/schemas/DeliveryCreateRequest/properties/${field}` }]),
      ),
      new_address: { type: "boolean", default: false, description: "true gives it another address. The old one is gone within a minute and does not come back." },
    },
  },
  DeliveryVersion: {
    type: "object",
    required: ["version", "live", "created_at", "by", "files", "strings", "bytes", "changed", "changed_files"],
    properties: {
      version: { type: "integer", minimum: 1 },
      live: { type: "boolean", description: "Whether the address shows this one." },
      created_at: TIMESTAMP,
      by: {
        type: "object",
        required: ["type", "name"],
        description: "Who published it.",
        properties: {
          type: { type: "string", enum: ["user", "api_key", "oauth_app", "delivery"], description: "delivery: it was published by itself. The others are as in DoneBy." },
          name: { type: ["string", "null"], description: "As in DoneBy; null with delivery." },
        },
      },
      files: COUNT,
      strings: { ...COUNT, description: "Texts in its files, each language counted." },
      bytes: COUNT,
      changed: { ...arrayOf({ type: "string" }), maxItems: 20, description: "Names of the first files that are not as in the version before, are new or are gone." },
      changed_files: { ...COUNT, description: "How many there are of these." },
    },
  },
  Site: {
    type: "object",
    required: ["origin", "created_at"],
    properties: { origin: { type: "string", examples: ["https://example.com"] }, created_at: TIMESTAMP },
  },
  SiteRequest: {
    type: "object",
    required: ["origin"],
    properties: {
      origin: {
        type: "string",
        minLength: 1,
        maxLength: 300,
        description: "The address of the site, with https; localhost, 127.0.0.1 and [::1] go with http too. A path in it is left off.",
      },
    },
  },
  EditRequest: {
    type: "object",
    required: ["origin", "address", "languages", "strings"],
    properties: {
      origin: { $ref: "#/components/schemas/SiteRequest/properties/origin", description: "The site that somebody picked a string on." },
      address: { type: "string", minLength: 1, maxLength: 500, description: "The address that the site gets its strings from: the url of a delivery." },
      languages: { ...arrayOf({ type: "string", maxLength: 100 }), minItems: 1, maxItems: 10, description: "The languages of the page. The base language is always in the answer." },
      strings: {
        ...arrayOf({ type: "object", required: ["key"], properties: { namespace: schemaRef("Namespace"), key: schemaRef("KeyName") } }),
        minItems: 1,
        maxItems: 20,
        description: "The strings that it can be. The project may not have all of them.",
      },
    },
  },
  EditStrings: {
    type: "object",
    required: ["project", "site", "may_manage", "delivery", "strings"],
    properties: {
      project: PROJECT_NAME,
      site: {
        type: "object",
        required: ["origin", "listed"],
        properties: { origin: { type: "string" }, listed: { type: "boolean", description: "Whether the site is on the list of the project." } },
      },
      may_manage: { type: "boolean", description: "Whether the caller may add the site to the list." },
      delivery: {
        type: "object",
        required: ["id", "name", "states", "automatic", "held"],
        description: "What stands behind the address. A saved text gets there by itself only with automatic, and without held.",
        properties: {
          id: UUID,
          name: { type: "string" },
          states: { ...arrayOf(schemaRef("TranslationState")), description: "The states of the texts it has." },
          automatic: { type: "boolean" },
          held: { type: "boolean" },
        },
      },
      strings: {
        ...arrayOf({
          type: "object",
          required: ["namespace", "key", "description", "max_length", "texts"],
          properties: {
            namespace: { type: "string" },
            key: { type: "string" },
            description: { type: "string" },
            max_length: MAX_LENGTH,
            texts: arrayOf({
              type: "object",
              required: ["language", "is_base", "text", "state", "may_write", "may_review", "delivered"],
              properties: {
                language: { type: "string" },
                is_base: { type: "boolean" },
                text: { type: "string", description: "Empty when there is none." },
                state: schemaRef("TranslationState"),
                may_write: { type: "boolean", description: "Whether the caller may write it." },
                may_review: { type: "boolean", description: "Whether the caller may approve it." },
                delivered: { type: "boolean", description: "Whether the delivery has this string in this language, once the text is in one of its states." },
              },
            }),
          },
        }),
        description: "Those of the request that the project has, in its order.",
      },
    },
  },

  // ----- OAuth -----
  OAuthClient: {
    type: "object",
    required: ["client_id", "name", "uri", "logo_uri", "kind"],
    properties: {
      client_id: {
        type: "string",
        description: text(
          "A UUID for clients registered with dynamic client registration, or the HTTPS URL of the client's",
          "metadata document.",
        ),
      },
      name: { type: "string", description: "Client name to show on the consent screen." },
      uri: { type: ["string", "null"], description: "Client home page (HTTPS), if declared." },
      logo_uri: {
        type: ["string", "null"],
        description: "Client logo URL (HTTPS), if declared. Chosen by the client and not verified, so the dashboard does not load it.",
      },
      kind: {
        type: "string",
        enum: ["dcr", "cimd"],
        description: text(
          "How the client identified itself. dcr: dynamic client registration (RFC 7591) at /oauth/register.",
          "cimd: client ID metadata document, the client_id is an HTTPS URL this instance fetched.",
        ),
      },
    },
  },
  OAuthRequest: {
    type: "object",
    required: ["id", "client", "redirect_uri", "redirect_host", "scopes", "expires_at"],
    properties: {
      id: { type: "string", pattern: "^[0-9a-f]{48}$" },
      client: schemaRef("OAuthClient"),
      redirect_uri: {
        type: "string",
        format: "uri",
        description: "Where the browser goes after the decision: an http(s) URL or an app's custom scheme.",
      },
      redirect_host: {
        type: "string",
        description: text(
          "What to show the user as the destination: host and port for http(s) redirect URIs, otherwise the",
          "scheme (with the host when there is one).",
        ),
      },
      scopes: { ...arrayOf(schemaRef("Scope")), description: "Requested scopes." },
      expires_at: { ...TIMESTAMP, description: "The request expires 10 minutes after the app started the flow." },
    },
  },
  OAuthRedirect: {
    type: "object",
    required: ["redirect_to"],
    properties: {
      redirect_to: {
        type: "string",
        format: "uri",
        description: "URL to navigate the browser to: the client's redirect_uri with the outcome in the query string.",
      },
    },
  },
  OAuthGrant: {
    type: "object",
    required: ["id", "client_id", "client_name", "client_uri", "scopes", "created_at", "last_used_at"],
    properties: {
      id: UUID,
      client_id: { type: "string", description: "Same as OAuthClient.client_id." },
      client_name: { type: "string" },
      client_uri: { type: ["string", "null"] },
      scopes: {
        ...arrayOf(schemaRef("Scope")),
        description: "What the app can do now: the scopes of its live tokens and pending authorization codes.",
      },
      created_at: TIMESTAMP,
      last_used_at: {
        ...NULLABLE_TIMESTAMP,
        description: "Last time the app refreshed a token or called the MCP endpoint (updated at most every few minutes).",
      },
    },
  },

  // ----- teams -----
  TeamSeats: {
    type: "object",
    required: ["allowed", "used", "enforced"],
    properties: {
      allowed: {
        ...NULLABLE_COUNT,
        description: text(
          "Seats the owner's plan gives: the member seats bought on Plus and Pro, 0 on Free. null when unlimited,",
          "as on an instance without billing.",
        ),
      },
      used: { ...COUNT, description: "People on the team plus pending invites: each holds one seat." },
      enforced: { type: "boolean", description: "Whether this instance sells plans and so limits seats." },
    },
  },
  TeamMember: {
    type: "object",
    required: ["user_id", "name", "email", "joined_at", "suspended", "projects"],
    properties: {
      user_id: UUID,
      name: { type: "string" },
      email: { type: "string", format: "email" },
      joined_at: TIMESTAMP,
      suspended: {
        type: "boolean",
        description: text(
          "true when the plan has fewer seats than people and this person is past the seats in the seat order",
          "(the people who joined last). They keep their projects and return when seats do; PATCH with keep",
          "moves them to the front.",
        ),
      },
      projects: { ...arrayOf(schemaRef("ProjectGrant")), description: "The owner's projects they work in, by slug, with what they may do there." },
    },
  },
  TeamInvite: {
    type: "object",
    required: ["id", "email", "created_at", "url", "projects"],
    properties: {
      id: { type: "string", format: "uuid" },
      email: { type: "string", format: "email", description: "The invited address, lowercase." },
      created_at: TIMESTAMP,
      url: {
        type: "string",
        format: "uri",
        description: text(
          "The link to share with the invited person (no email is sent): the dashboard page where they answer the",
          "invite, with the invite's secret in its t parameter. Accepting needs that secret and an account with the",
          "invited address, so keep the link between you and them. Only the owner's views of an invite carry it.",
        ),
      },
      projects: { ...arrayOf(schemaRef("ProjectGrant")), description: "The projects accepting adds them to, by slug, with what they may do there." },
    },
  },
  Team: {
    type: "object",
    required: ["seats", "members", "invites"],
    properties: {
      seats: schemaRef("TeamSeats"),
      members: { ...arrayOf(schemaRef("TeamMember")), description: "In seat order: the first seats.allowed people are active." },
      invites: { ...arrayOf(schemaRef("TeamInvite")), description: "Pending invites, oldest first." },
    },
  },
  TeamInviteRequest: {
    type: "object",
    required: ["email", "projects"],
    properties: {
      email: { type: "string", format: "email", maxLength: 254, description: "The address of the person to invite." },
      projects: {
        type: "array",
        minItems: 1,
        maxItems: 500,
        items: schemaRef("ProjectGrantRequest"),
        description: "Projects the caller owns, which accepting adds the person to, each with what they may do there.",
      },
    },
  },
  TeamInviteUpdateRequest: {
    type: "object",
    required: ["projects"],
    properties: {
      projects: {
        type: "array",
        minItems: 1,
        maxItems: 500,
        items: schemaRef("ProjectGrantRequest"),
        description: "The new list of the caller's projects the invite adds the person to; it replaces the old one.",
      },
    },
  },
  TeamMemberUpdateRequest: {
    type: "object",
    description: "At least one field.",
    properties: {
      projects: {
        type: "array",
        maxItems: 500,
        items: schemaRef("ProjectGrantRequest"),
        description: text(
          "The new list of the caller's projects the person works in; it replaces the old one. An empty list",
          "keeps them on the team, holding their seat, with no projects.",
        ),
      },
      keep: {
        type: "boolean",
        const: true,
        description: text(
          "Moves the person to the front of the seat order, so when the plan has fewer seats than people they",
          "stay active and the person last in the order is suspended instead.",
        ),
      },
    },
  },
  ReceivedInvite: {
    type: "object",
    required: ["id", "owner", "projects", "created_at"],
    properties: {
      id: { type: "string", format: "uuid" },
      owner: {
        type: "object",
        required: ["name", "email"],
        description: "Who invited the caller.",
        properties: { name: { type: "string" }, email: { type: "string", format: "email" } },
      },
      projects: { ...arrayOf(schemaRef("ProjectGrant")), description: "The projects it adds the caller to, with what they may do there." },
      created_at: TIMESTAMP,
    },
  },
  InviteAcceptRequest: {
    type: "object",
    required: ["token"],
    properties: {
      token: {
        type: "string",
        maxLength: 200,
        description: "The secret in the t parameter of the invite link the owner sent (TeamInvite url).",
      },
    },
  },
  InviteAccepted: {
    type: "object",
    required: ["projects"],
    properties: {
      projects: { ...arrayOf(schemaRef("ProjectRef")), description: "The projects the caller now works in." },
    },
  },
  ProjectMember: {
    type: "object",
    required: ["user_id", "name", "role", "permission", "languages", "suspended", "added_at"],
    properties: {
      user_id: UUID,
      name: { type: "string" },
      email: { type: "string", format: "email", description: "Only when the project's owner asks." },
      role: { type: "string", enum: ["owner", "member"] },
      permission: schemaRef("Permission"),
      languages: RIGHT_LANGUAGES,
      suspended: {
        type: "boolean",
        description: "Whether the owner's seats leave this member's access paused; always false for the owner.",
      },
      added_at: { ...TIMESTAMP, description: "When the member was added; the project's creation for its owner." },
    },
  },
  ProjectMemberRequest: {
    type: "object",
    required: ["permission"],
    properties: { permission: schemaRef("Permission"), languages: REQUEST_LANGUAGES },
  },

  // ----- plans and billing -----
  PlanId: { type: "string", enum: ["free", "plus", "pro"], description: "A plan, from the smallest to the largest." },
  PlanLimits: {
    type: "object",
    description: "What a plan allows; null is unlimited.",
    required: ["words", "monthly_credits", "api_keys_per_project"],
    properties: {
      words: { ...NULLABLE_COUNT, description: "Words stored in all of the account's projects, in every language." },
      monthly_credits: { ...NULLABLE_COUNT, description: "AI credits each month; one credit is one source word translated into one language." },
      api_keys_per_project: { ...NULLABLE_COUNT, description: "API keys each project may have." },
    },
  },
  Price: {
    type: "object",
    required: ["amount", "currency", "interval"],
    properties: {
      amount: { ...COUNT, description: "In the currency's smallest unit: cents for USD." },
      currency: { type: "string", pattern: "^[a-z]{3}$", description: "ISO 4217 code, lowercase.", examples: ["usd"] },
      interval: {
        type: ["string", "null"],
        description: "How often a subscription bills (month, year); null for a one-time purchase such as a credit pack.",
        examples: ["month"],
      },
    },
  },
  BillingPlan: {
    allOf: [
      schemaRef("PlanLimits"),
      {
        type: "object",
        required: ["id", "name", "price", "seat_price", "yearly"],
        properties: {
          id: schemaRef("PlanId"),
          name: { type: "string", examples: ["Plus"] },
          price: {
            ...nullable(schemaRef("Price")),
            description: text(
              "The plan's price by the month for its owner alone: the Polar product's fixed price plus one seat,",
              "the owner's, when the product also has a per-seat price. null on an instance without billing, and",
              "when Polar cannot be reached.",
            ),
          },
          seat_price: {
            ...nullable(schemaRef("Price")),
            description: text(
              "What each person the owner invites adds a month: the Polar product's price per seat. null for plans",
              "that sell no seats (Free), on an instance without billing, and when Polar cannot be reached.",
            ),
          },
          yearly: {
            ...nullable({
              type: "object",
              required: ["price", "seat_price"],
              properties: {
                price: { ...nullable(schemaRef("Price")), description: "The price of a year for the owner alone; null when Polar cannot be reached." },
                seat_price: { ...nullable(schemaRef("Price")), description: "What each person the owner invites adds a year; null when Polar cannot be reached." },
              },
            }),
            description: text(
              "The same plan paid by the year: the limits, monthly credits included, are the same. null for a plan",
              "this instance does not sell by the year (Free, one without a yearly Polar product, and every plan",
              "without billing).",
            ),
          },
        },
      },
    ],
  },
  CreditPack: {
    type: "object",
    required: ["id", "credits", "price"],
    properties: {
      id: { type: "string", description: "The pack's Polar product id; send it as product to POST /v1/billing/checkout." },
      credits: { type: "integer", minimum: 1, description: "Purchased AI credits the pack adds; they never expire." },
      price: { ...nullable(schemaRef("Price")), description: "null when Polar cannot be reached." },
    },
  },
  BillingCatalog: {
    type: "object",
    required: ["enabled", "plans", "credit_packs"],
    properties: {
      enabled: { type: "boolean", description: "Whether this instance sells plans. When false, no plan limits apply." },
      plans: { ...arrayOf(schemaRef("BillingPlan")), description: "Free, Plus and Pro, in that order." },
      credit_packs: { ...arrayOf(schemaRef("CreditPack")), description: "Empty when billing is off." },
    },
  },
  BillingSubscription: {
    type: "object",
    required: ["status", "plan", "interval", "cancel_at_period_end", "current_period_end"],
    properties: {
      status: {
        type: ["string", "null"],
        description: text(
          "Polar's status: active, trialing and past_due give the plan; canceled, unpaid, paused and others do not.",
        ),
        examples: ["active"],
      },
      plan: {
        type: ["string", "null"],
        enum: ["plus", "pro", null],
        description: text(
          "The plan the subscription renews on: the plan of a switch scheduled for the next period, else its",
          "current plan. It differs from the account's plan while such a switch waits.",
        ),
      },
      interval: {
        ...NULLABLE_INTERVAL,
        description: text(
          "How the subscription is paid from its next renewal: the interval of a switch scheduled for then, else",
          "the one it is paid by now (plan.interval). null once it has ended.",
        ),
      },
      cancel_at_period_end: { type: "boolean", description: "The subscription ends at the end of this period; the account then returns to Free." },
      current_period_end: {
        ...NULLABLE_TIMESTAMP,
        description: "End of the period paid for, a month or a year; null when the subscription does not set the account's plan.",
      },
    },
  },
  BillingAccount: {
    type: "object",
    description: "With billing off, only enabled (false).",
    required: ["enabled"],
    properties: {
      enabled: { type: "boolean" },
      plan: {
        type: "object",
        required: ["id", "name", "interval"],
        properties: {
          id: schemaRef("PlanId"),
          name: { type: "string" },
          interval: { ...NULLABLE_INTERVAL, description: "How the plan is paid now; null without a live subscription." },
        },
      },
      limits: { ...schemaRef("PlanLimits"), description: "The limits of the account's plan." },
      usage: {
        type: "object",
        required: ["words"],
        properties: { words: { ...COUNT, description: "Words stored in all of the account's projects." } },
      },
      credits: {
        type: "object",
        required: ["plan_left", "plan_allowance", "purchased", "period_start", "period_end"],
        properties: {
          plan_left: { ...NULLABLE_COUNT, description: "Plan credits left this month (they do not roll over); null when unlimited." },
          plan_allowance: { ...NULLABLE_COUNT, description: "The plan's credits each month; null when unlimited." },
          purchased: { ...COUNT, description: "Credits left that never expire: bought ones and those an account starts with. They are spent after the plan's." },
          period_start: { ...TIMESTAMP, description: "When this month of the plan's credits started." },
          period_end: {
            ...TIMESTAMP,
            description: text(
              "When the plan's credits renew. On a plan paid by the year that is the end of one of the year's",
              "months, and the year ends at the subscription's current_period_end.",
            ),
          },
        },
      },
      subscription: { ...nullable(schemaRef("BillingSubscription")), description: "The Polar subscription; null when there is none." },
      seats: schemaRef("BillingSeats"),
      portal: {
        type: "boolean",
        description: text(
          "Whether POST /v1/billing/portal opens Polar's customer portal for this account: true once it has a",
          "subscription or has bought a credit pack.",
        ),
      },
    },
  },
  BillingSeats: {
    type: "object",
    description: "Seats for the people on the account's team; each person and each pending invite holds one.",
    required: ["allowed", "used", "purchased", "for_sale"],
    properties: {
      allowed: {
        ...NULLABLE_COUNT,
        description: text(
          "Seats the account may fill: the seats bought on Plus and Pro, 0 on Free.",
        ),
      },
      used: { ...COUNT, description: "People on the team plus pending invites." },
      purchased: {
        ...COUNT,
        description: "Member seats on the Polar subscription: its seat count less the owner's own seat.",
      },
      for_sale: {
        type: "boolean",
        description: text(
          "Whether POST /v1/billing/seats can change them: on Plus or Pro with a live subscription that is not",
          "set to end.",
        ),
      },
    },
  },
  SeatsUpdateRequest: {
    type: "object",
    required: ["seats"],
    properties: {
      seats: {
        type: "integer",
        minimum: 0,
        maximum: 1000,
        description: "Member seats wanted, not counting the owner's own seat; at least the seats in use.",
      },
      expected: {
        type: "integer",
        minimum: 0,
        description: text(
          "Optional: the member seats the caller saw when it confirmed the change (seats.purchased of",
          "GET /v1/billing). When the subscription has another count in Polar now, the change gets 409 with",
          "details.purchased and nothing is billed or credited, so a change confirmed as adding or removing",
          "some seats never bills another difference. Left out, the change starts from whatever count Polar has.",
        ),
      },
      plan: {
        type: "string",
        enum: ["plus", "pro"],
        description: text(
          "Optional: the plan the change was priced on. When the subscription has another one in Polar now, the",
          "change gets 409 with details.plan, details.interval and details.purchased, and nothing is billed or",
          "credited.",
        ),
      },
      interval: {
        type: "string",
        enum: ["month", "year"],
        description: text(
          "Optional: how that plan was paid when the change was confirmed. When it is paid the other way now, the",
          "change gets the same 409.",
        ),
      },
    },
  },
  SeatsUpdated: {
    type: "object",
    required: ["seats"],
    properties: {
      seats: {
        type: "object",
        required: ["allowed", "used", "purchased"],
        properties: { allowed: NULLABLE_COUNT, used: COUNT, purchased: COUNT },
      },
    },
  },
  CheckoutRequest: {
    type: "object",
    required: ["product"],
    properties: {
      product: {
        type: "string",
        description: "plus, pro, or the id of a credit pack from GET /v1/billing/plans.",
        examples: ["pro"],
      },
      interval: {
        type: "string",
        enum: ["month", "year"],
        description: text(
          "How to pay for a plan. Left out, it is paid the way the account pays now, or by the month without a",
          "live subscription. year needs a plan sold so (yearly in GET /v1/billing/plans). A credit pack is paid",
          "once and takes no interval.",
        ),
      },
      expected: {
        type: "string",
        enum: ["checkout", "now", "next_period", "keep"],
        description: text(
          "Optional: what the user was told the plan does. checkout opens a payment page, now switches the",
          "subscription and charges its card, next_period switches it at the next renewal, keep calls off the",
          "switch that waits for the renewal. When it would do",
          "something else by now, the request gets 409 with details.effective, and nothing is changed, charged or",
          "opened. Left out, it does what the account's subscription calls for. A credit pack takes none.",
        ),
      },
      seats: {
        type: "integer",
        minimum: 0,
        description: text(
          "Optional: the member seats the price was shown for (seats.purchased of GET /v1/billing). When a switch",
          "that applies now finds another count in Polar, it gets 409 with details.purchased, and nothing is",
          "changed or charged. A credit pack takes none.",
        ),
      },
    },
  },
  CheckoutResult: {
    oneOf: [
      {
        type: "object",
        description: "A new checkout: send the user to Polar's payment page.",
        required: ["url"],
        properties: { url: { type: "string", format: "uri" } },
      },
      {
        type: "object",
        description: text(
          "A live subscription switched, will, or no longer does. After now, the account changes when Polar",
          "confirms it; after the others, GET /v1/billing usually shows it already.",
        ),
        required: ["changed", "effective"],
        properties: {
          changed: OK_TRUE,
          effective: {
            type: "string",
            enum: ["now", "next_period", "keep"],
            description: text(
              "now for a switch that takes nothing away (a plan as large or larger, for as long or longer), whose",
              "difference is billed at once; next_period for one that waits for the next renewal: a smaller plan,",
              "or the month instead of the year; keep when such a switch was called off, so the plan goes on.",
            ),
          },
        },
      },
    ],
  },
  BillingPortal: {
    type: "object",
    required: ["url"],
    properties: { url: { type: "string", format: "uri", description: "Polar's customer portal, signed in as this customer." } },
  },
  PolarWebhookEvent: {
    type: "object",
    description: "A Polar webhook event, as Polar sends it.",
    required: ["type", "data"],
    properties: {
      type: { type: "string", examples: ["subscription.updated"] },
      timestamp: TIMESTAMP,
      data: { type: "object", description: "The subscription or order the event is about." },
    },
  },
};

// ---------- parameters ----------

const idParameter = (description: string, example: string): JsonObject => ({
  name: "id",
  in: "path",
  required: true,
  description,
  schema: { type: "string" },
  example,
});

const parameters: Record<ParameterName, JsonObject> = {
  ProjectSlug: {
    name: "slug",
    in: "path",
    required: true,
    description: "Project slug.",
    schema: { type: "string", maxLength: 64, pattern: SLUG_PATTERN },
    example: "demo-app",
  },
  KeyPath: {
    name: "key",
    in: "path",
    required: true,
    description: "Key name, percent-encoded. The namespace query parameter selects the namespace (default: default).",
    schema: schemaRef("KeyName"),
    example: "home.title",
  },
  LanguageTagPath: {
    name: "tag",
    in: "path",
    required: true,
    description: "Language tag.",
    schema: schemaRef("LanguageTag"),
    example: "vi",
  },
  TagPath: {
    name: "tag",
    in: "path",
    required: true,
    description: "The tag, percent-encoded. The case of ASCII letters does not matter.",
    schema: schemaRef("TagName"),
    example: "release-2",
  },
  OperationId: idParameter("Operation ID, from the answer of the action or from GET /v1/projects/{slug}/operations.", OPERATION_ID),
  TokenId: idParameter("PAT id, from GET /v1/auth/tokens.", TOKEN_ID),
  ApiKeyId: idParameter("API key id, from GET /v1/projects/{slug}/api-keys.", API_KEY_ID),
  ScreenshotId: idParameter("Screenshot id, from GET /v1/projects/{slug}/keys/{key}/screenshots.", SCREENSHOT_ID),
  WebhookId: idParameter("Webhook id, from GET /v1/projects/{slug}/webhooks.", WEBHOOK_ID),
  OAuthRequestId: idParameter("Authorization request id, from the consent screen URL (/#/authorize/<id>).", OAUTH_REQUEST_ID),
  OAuthGrantId: idParameter("Grant id, from GET /v1/oauth/grants.", GRANT_ID),
  ProviderPath: {
    name: "provider",
    in: "path",
    required: true,
    description: "The provider, one of those GET /v1/auth/config lists.",
    schema: schemaRef("ProviderId"),
    example: "github",
  },
  DeviceUserCode: {
    name: "code",
    in: "path",
    required: true,
    description: text(
      "The sign-in code the client shows, such as BCDF-GHJK: 8 letters, in any case, with or without the hyphen.",
    ),
    schema: { type: "string", maxLength: 20 },
    example: "BCDF-GHJK",
  },
  InviteId: idParameter("Invite id, from GET /v1/team (the owner's) or GET /v1/invites (the invited person's).", INVITE_ID),
  DeliveryId: idParameter("Delivery ID, from GET /v1/projects/{slug}/deliveries.", STRINGS_ID),
  CommentId: idParameter("Comment id, from GET /v1/projects/{slug}/comments.", COMMENT_ID),
  MemberUserId: {
    name: "userId",
    in: "path",
    required: true,
    description: "The person's user id, from GET /v1/team or GET /v1/projects/{slug}/members.",
    schema: { type: "string" },
    example: MEMBER_ID,
  },
  LanguageQuery: {
    name: "language",
    in: "query",
    required: true,
    description: "Language tag; the language must exist in the project.",
    schema: schemaRef("LanguageTag"),
    example: "vi",
  },
  NamespaceFilter: {
    name: "namespace",
    in: "query",
    required: false,
    description: "Only include keys of this namespace. Omit to include every namespace.",
    schema: { type: "string", maxLength: 200 },
  },
  NamespaceSelector: {
    name: "namespace",
    in: "query",
    required: false,
    description: "Namespace of the key.",
    schema: schemaRef("Namespace"),
  },
  KeySearch: {
    name: "q",
    in: "query",
    required: false,
    description: "Only keys whose name contains this text (SQL LIKE, so % and _ act as wildcards; a text over 48 bytes is compared as it is).",
    schema: { type: "string" },
    example: "home.",
  },
  TextSearch: {
    name: "search",
    in: "query",
    required: false,
    description: text(
      "Only keys that show this text: in the key name, the base-language text or a translation into one of the",
      "requested languages. Case is ignored, and there are no wildcards.",
    ),
    schema: { type: "string", maxLength: 500 },
    example: "bus",
  },
  Limit: {
    name: "limit",
    in: "query",
    required: false,
    description: "Maximum number of rows to return.",
    schema: { type: "integer", minimum: 1, maximum: 200, default: 50 },
  },
  Cursor: {
    name: "cursor",
    in: "query",
    required: false,
    description: "next_cursor of the previous page, passed back unchanged. Omit for the first page.",
    schema: { type: "string" },
  },
  MissingOnly: {
    name: "missing",
    in: "query",
    required: false,
    description: "Set to 1 to keep only keys whose translation is empty or absent. Other values are ignored.",
    schema: { type: "string", enum: ["1"] },
  },
  TagFilter: {
    name: "tag",
    in: "query",
    required: false,
    description: text(
      "Only keys that these tags pick, at most 50 with commas between: a key with any of them, and with none of those",
      "that have a hyphen in front. release-* is every tag that starts with release-. So ios,release-*,-old finds",
      "keys with the tag ios or any release tag, without the tag old. The case of ASCII letters does not matter.",
    ),
    schema: { type: "string" },
    example: "release-2,-old",
  },
  CommentsFilter: {
    name: "comments",
    in: "query",
    required: false,
    description: text(
      "open keeps only keys with an open thread of comments: about one of the languages that the request is for, about the base",
      "language, or about the key as a whole. A request without a language looks at all of them. A project API key that only reads gets 403.",
    ),
    schema: { type: "string", enum: ["open"] },
  },
  WithIssues: {
    name: "checks",
    in: "query",
    required: false,
    description: "Set to 1 to get what the checks find in each text (issues). Other values are ignored.",
    schema: { type: "string", enum: ["1"] },
  },
  WithIgnored: {
    name: "ignored",
    in: "query",
    required: false,
    description: "Set to 1 to list the findings too that somebody ignored. In a list of translations it goes with checks=1. Other values are ignored.",
    schema: { type: "string", enum: ["1"] },
  },
  FindingsFilter: {
    name: "findings",
    in: "query",
    required: false,
    description: text(
      "Together with checks=1: only keys with a finding of this severity that nobody ignored, in one of the languages.",
      "Such a page goes over at most 2,000 texts, so it can be short or empty while next_cursor says that more are left:",
      "go on until it is null. Not with count=1 (400).",
    ),
    schema: { type: "string", enum: ["error", "warning"] },
  },
  CodesFilter: {
    name: "codes",
    in: "query",
    required: false,
    description: "Together with checks=1: only keys with a finding of one of these checks, with commas between. With findings, one finding has to be both. Pages are as with findings.",
    style: "form",
    explode: false,
    schema: { ...arrayOf(schemaRef("QACode")), minItems: 1 },
    example: ["missing_placeholder", "too_long"],
  },
  StateFilter: {
    name: "state",
    in: "query",
    required: false,
    description: text(
      "Keep only translations in this state, or in one of several with commas between, such as",
      "untranslated,translated. untranslated also matches keys that have no translation yet.",
    ),
    schema: { type: "string" },
    example: "translated",
  },
};

// ---------- responses ----------

const errorContent = (examples: { [id: string]: Example }): JsonObject => ({
  "application/json": { schema: schemaRef("Error"), examples },
});

const errorExample = (summary: string, code: string, message: string, details?: JsonObject): Example => ({
  summary,
  value: { error: details ? { code, message, details } : { code, message } },
});

const CARD_NOT_CHARGED = "The card could not be charged, so nothing changed. Choose another card, then try again.";

const responses: Record<ResponseName, JsonObject> = {
  Ok: {
    description: "Done.",
    content: { "application/json": { schema: schemaRef("Ok"), example: { ok: true } } },
  },
  BadRequest: {
    description: text(
      "Validation failed (code validation). The message names the problem; details.field names the offending",
      "field when there is one. Fix the request before retrying. Code too_large instead: a delivery would have more than",
      `${MAX_BYTES / 1e6} MB or 2,000 files. Code would_be_empty: a change would leave a delivery without any string.`,
    ),
    content: errorContent({
      missingField: errorExample("Missing field", "validation", "Missing or invalid field: key", { field: "key" }),
      invalidValue: errorExample(
        "Invalid value",
        "validation",
        "state must be one of: untranslated, translated, reviewed",
      ),
    }),
  },
  Unauthorized: {
    description: text(
      "No usable credentials (code unauthorized): the token is missing, unknown or revoked, the operation needs a",
      "user PAT but got a project API key, the login email and password do not match, or a project API key was",
      "created by a member who no longer has access to the project (it works again if they get access back).",
    ),
    content: errorContent({
      missingCredentials: errorExample("Missing or invalid token", "unauthorized", "Missing or invalid credentials"),
      userTokenRequired: errorExample(
        "Project API key on a user-only operation",
        "unauthorized",
        "A user token is required (login or PAT)",
      ),
      invalidLogin: errorExample("Wrong email or password", "unauthorized", "Invalid email or password"),
      keyCreatorRemoved: errorExample(
        "Project API key whose creator no longer has access",
        "unauthorized",
        "This API key does not work: the person who created it no longer has access to the project. It works again if they get access back; ask the project's owner for another key.",
      ),
    }),
  },
  Forbidden: {
    description: text(
      "The credentials are valid but not allowed here (code forbidden): a project API key lacks a scope listed",
      "in x-required-scope or belongs to another project, an app connected through OAuth (via MCP) called a",
      "consent, connected-app or team operation that needs a signed-in user, a member's right in the project is not",
      "enough (details.permission is the least that is, and details.language the language it is missing in), a member",
      "called an operation only its owner may (renaming or deleting the project, managing its members), or an",
      "invite was accepted without the secret of the link its owner sent. Use a",
      "key with the listed scopes, or a user PAT, or ask the owner for the right. Code seat_suspended instead: the caller is a member whose",
      "access is paused because the owner's plan has fewer seats than people on the team, or uses a project API",
      "key such a member created; it returns when the owner adds a seat, removes someone or keeps this member.",
    ),
    content: errorContent({
      missingScope: errorExample("Missing scope", "forbidden", "API key lacks the 'write' scope"),
      otherProject: errorExample("Key of another project", "forbidden", "API key does not belong to this project"),
      connectedApp: errorExample(
        "Connected app on a session-only operation",
        "forbidden",
        "This action needs a signed-in session, not a connected app",
      ),
      missingRight: errorExample(
        "Right not enough",
        "forbidden",
        "You can translate in this project, and this takes the right to edit. Ask the project's owner to change it.",
        { permission: "edit" },
      ),
      missingLanguage: errorExample(
        "Right in another language",
        "forbidden",
        "You can translate in this project, but not in 'de'. Ask the project's owner to change it.",
        { permission: "translate", language: "de" },
      ),
      ownerOnly: errorExample("Owner-only operation", "forbidden", "Only the project's owner can delete it"),
      inviteLink: errorExample(
        "Invite accepted without its link",
        "forbidden",
        "Open the invite link the project owner sent you to accept this invite.",
      ),
      seatSuspended: errorExample(
        "Member suspended for want of seats",
        "seat_suspended",
        "Your access to this project is paused: its owner's plan has fewer seats than people on the team. Ask the owner to add a seat.",
      ),
    }),
  },
  NotFound: {
    description: text(
      "The project, language, key or other resource does not exist (code not_found). Projects of another user",
      "that the caller does not work in as a member are reported as not found too.",
    ),
    content: errorContent({
      project: errorExample("Unknown project", "not_found", "Project not found"),
      key: errorExample("Unknown key", "not_found", "Key 'home.title' not found in namespace 'default'"),
      language: errorExample("Unknown language", "not_found", "Language 'xx' not found"),
    }),
  },
  Conflict: {
    description: text(
      "The request conflicts with the current state (code conflict), for example a duplicate email, slug,",
      "language or key, deleting the base language, reviewing an empty translation, a project without a base",
      "language, more tags than a project may have, an operation that was taken back already, or a delivery that",
      "somebody else is publishing. Code limit_reached instead: the project has as many deliveries or sites as it may",
      "(details.limit).",
    ),
    content: errorContent({
      duplicateKey: errorExample(
        "Duplicate key",
        "conflict",
        "Key 'home.title' already exists in namespace 'default'",
      ),
      baseLanguage: errorExample("Base language", "conflict", "Cannot delete the base language"),
      undoneAlready: errorExample("Operation taken back before", "conflict", "This action has been taken back already."),
      limitReached: errorExample("No more deliveries", "limit_reached", `A project has at most ${DELIVERIES_MAX} deliveries`, { limit: DELIVERIES_MAX }),
      pausedWebhook: errorExample(
        "Test delivery to a paused webhook",
        "conflict",
        "This webhook is on hold: the person who created it no longer has access to the project. It is delivered to again if they get access back.",
      ),
    }),
  },
  TooLarge: {
    description: "The file is larger than 10 MB (code too_large). Split it into several files.",
    content: errorContent({
      file: errorExample("File over 10 MB", "too_large", "data is larger than 10 MB. Split it into several files"),
    }),
  },
  TooManyRequests: {
    description: text(
      "Rate limited (code rate_limited): the caller used up its allowance for a few seconds. Wait the number of",
      "seconds in Retry-After (also details.retry_after), then send the request again. quota_exceeded is a daily",
      "limit instead: details.metric is mt_characters for the characters of machine translation, writes for the",
      "database rows written and comments for the comments of an account, and details.scope says whether the account or the whole instance used it up. Retry-After",
      "then counts down to 00:00 UTC. See Rate limits in the API description.",
    ),
    headers: {
      "Retry-After": { description: "Seconds to wait before sending the request again.", schema: { type: "integer", minimum: 1 } },
    },
    content: errorContent({
      rateLimited: errorExample(
        "Allowance used up",
        "rate_limited",
        "Too many requests for this API key. Wait 10 seconds, then try again.",
        { retry_after: 10 },
      ),
      signIn: errorExample(
        "Too many sign-in attempts",
        "rate_limited",
        "Too many sign-in attempts from your network. Wait a minute, then try again.",
        { retry_after: 60 },
      ),
      dailyMachineTranslation: errorExample(
        "Daily machine translation limit",
        "quota_exceeded",
        "Machine translation is paused until 00:00 UTC: the daily limit of 3,000,000 characters for the account that owns this project is used up.",
        { retry_after: 20512, metric: "mt_characters", scope: "account", limit: 3000000, used: 3000000, resets_at: "2026-12-20T00:00:00.000Z" },
      ),
      dailyWrites: errorExample(
        "Daily write budget",
        "quota_exceeded",
        "Your account has used its daily budget of 200,000 database rows written. Changes are paused until 00:00 UTC; reading still works.",
        { retry_after: 20512, metric: "writes", scope: "account", limit: 200000, used: 200143, resets_at: "2026-12-20T00:00:00.000Z" },
      ),
      dailyComments: errorExample(
        "Daily comments",
        "quota_exceeded",
        `Your account has written ${COMMENTS_A_DAY} comments today, which is all it may. Go on after 00:00 UTC.`,
        { retry_after: 20512, metric: "comments", scope: "account", limit: COMMENTS_A_DAY, used: COMMENTS_A_DAY, resets_at: "2026-12-20T00:00:00.000Z" },
      ),
    }),
  },
  CaptchaFailed: {
    description: text(
      "The Turnstile browser check failed (code captcha_failed): Cloudflare refused the token, it was used before",
      "or expired, or it was solved for another action or site. Render a fresh widget and send its new token.",
    ),
    content: errorContent({
      failed: errorExample(
        "Check failed",
        "captcha_failed",
        "The browser check did not pass or has expired. Complete it again and resubmit",
      ),
    }),
  },
  SignupUnavailable: {
    description: text(
      "Sign-up cannot go ahead right now: Cloudflare Turnstile could not verify the token in time (code",
      "captcha_unavailable; try again shortly), or the instance is read-only (code read_only, see Rate limits).",
    ),
    content: errorContent({
      unavailable: errorExample(
        "Siteverify did not answer",
        "captcha_unavailable",
        "The browser check cannot be verified right now. Try again in a minute",
      ),
      readOnly: errorExample(
        "Read-only instance",
        "read_only",
        "Changes are turned off on this instance (DAILY_WRITE_LIMIT is 0). Reading still works.",
      ),
    }),
  },
  ReadOnlyInstance: {
    description: "The instance is read-only (code read_only): a daily write budget is set to 0. See Rate limits.",
    content: errorContent({
      readOnly: errorExample(
        "Read-only instance",
        "read_only",
        "Changes are turned off on this instance (DAILY_WRITE_LIMIT is 0). Reading still works.",
      ),
    }),
  },
  AccountDeleteForbidden: {
    description: text(
      "Nothing was deleted (code forbidden): the password is not the account's, the emailed code went to another",
      "address, or the provider's account is not connected (details.field is password, code or provider); a",
      "provider was sent where a password or an emailed code can confirm, and details.field says which; or the",
      "caller is an app connected through OAuth.",
      "Code wrong_code instead: that is not the emailed code, and details.left tries are left.",
    ),
    content: errorContent({
      wrongPassword: errorExample("Wrong password", "forbidden", "That is not your password", { field: "password" }),
      connectedApp: errorExample(
        "Connected app on a session-only operation",
        "forbidden",
        "This action needs a signed-in session, not a connected app",
      ),
    }),
  },
  PasswordResetExpired: {
    description: text(
      "The link no longer works (code expired): it is older than an hour, it or a later link of the account was",
      "used, or its token is unknown. The password stays as it was.",
    ),
    content: errorContent({
      expired: errorExample("Old or used link", "expired", "This link has expired or was already used. Ask for a new one."),
    }),
  },
  PasswordResetUnavailable: {
    description: "This instance is not set up to send email (code email_unavailable), so it sends no reset links.",
    content: errorContent({
      noEmail: errorExample(
        "No email on this instance",
        "email_unavailable",
        "This instance sends no email, so it cannot reset passwords. Ask whoever runs it.",
      ),
    }),
  },
  LoginCodeRefused: {
    description: "That is not the code (code wrong_code). details.left tries are left with this request.",
    content: errorContent({
      wrong: errorExample("Wrong code", "wrong_code", "That is not the code. 4 tries left.", { field: "code", left: 4 }),
    }),
  },
  LoginCodeExpired: {
    description: text(
      "The code no longer works (code expired): it is older than ten minutes, it was used, five wrong ones were",
      "tried, or the request is unknown.",
    ),
    content: errorContent({
      expired: errorExample("Old or used code", "expired", "This code no longer works. Ask for a new one."),
    }),
  },
  LoginCodeUnavailable: {
    description: text(
      "This instance sends no login codes (code email_unavailable). With signup also: Cloudflare Turnstile could",
      "not verify the token in time (code captcha_unavailable), or the instance is read-only (code read_only).",
    ),
    content: errorContent({
      noEmail: errorExample(
        "No email on this instance",
        "email_unavailable",
        "This instance sends no email, so it cannot send a code. Log in another way.",
      ),
    }),
  },
  AccessQuestion: {
    description: text(
      "The code is right, and the person has to say something first (code confirm_access). Nobody proved this",
      "address yet, so someone else may have made the account. details holds the other ways in: password (whether",
      "there is one), providers and created_at. Show them and send the request again with other_access; the code",
      "still works, and asking used up no try. Code conflict instead: the address got an account a moment ago;",
      "send the same request again.",
    ),
    content: errorContent({
      confirm: errorExample(
        "Are the other ways in yours?",
        "confirm_access",
        "This account can be opened in other ways too. Say whether they are yours: send other_access as keep or end.",
        { field: "other_access", password: true, providers: [], created_at: T1 },
      ),
    }),
  },
  ProviderRefused: {
    description: "The provider vouches for no address of this person (code email_unverified), so no account was made.",
    content: errorContent({
      unverified: errorExample(
        "No verified address",
        "email_unverified",
        "Your GitHub account has no verified email address. Verify it there, then try again.",
      ),
    }),
  },
  ProviderExpired: {
    description: "The provider refused the code (code expired): it is old, was used, or belongs to another verifier.",
    content: errorContent({
      expired: errorExample("Old or used code", "expired", "The sign-in at Google ran out or was already used. Start it again."),
    }),
  },
  ProviderUnavailable: {
    description: "The provider failed, or this instance is set up wrong there (code provider_unavailable).",
    content: errorContent({
      unavailable: errorExample("No usable answer", "provider_unavailable", "Google did not answer as expected. Try again in a minute."),
    }),
  },
  AccountExists: {
    description: text(
      "Nobody was signed in (code account_exists): the address already has an account, which this provider is not",
      "connected to. An address alone joins nothing. Log in to the account another way, then connect the provider",
      "with POST /v1/auth/methods/{provider}. details.open names the providers that open it already.",
    ),
    content: errorContent({
      exists: errorExample(
        "The address has an account",
        "account_exists",
        "This address already has an account. Log in to it once, then connect Google to it.",
        { provider: "google", email: "ana@example.com", open: ["github"] },
      ),
    }),
  },
  ConnectConflict: {
    description: "The provider's account opens another account, or this one is connected to that provider already (code conflict).",
    content: errorContent({
      taken: errorExample("Opens another account", "conflict", "This Google account already opens another locodeck account.", { provider: "google" }),
      connected: errorExample(
        "Another one is connected",
        "conflict",
        "Your account is already connected to GitHub as ana-dev. Disconnect that first.",
        { provider: "github" },
      ),
    }),
  },
  DeviceLoginExpired: {
    description: text(
      "The sign-in request expired, its key was already collected, or the device code is unknown (code expired).",
      "Start a new request with POST /v1/auth/device.",
    ),
    content: errorContent({
      expired: errorExample(
        "Expired or already used",
        "expired",
        "This sign-in request expired or was already used. Start a new one with `locodeck login --project <slug>`.",
      ),
    }),
  },
  DeviceLoginDenied: {
    description: text(
      "The project's owner or one of its members denied the request, or the member who approved it has no",
      "access to the project now (removed, left, or suspended) or may not edit it any more, so no key is made (code",
      "access_denied). Asking again only makes sense when they say so, or after someone who may approves a new request.",
    ),
    content: errorContent({
      denied: errorExample("Denied", "access_denied", "The project's owner or one of its members denied this sign-in request"),
      approverGone: errorExample(
        "Approved by someone without access now",
        "access_denied",
        "The person who approved this sign-in request can no longer make API keys for the project, so it gives no key. Start a new one with `locodeck login --project <slug>` and ask the project's owner, or a member who can edit the project, to approve it.",
      ),
    }),
  },
  DatabaseUnavailable: {
    description: "The database did not answer (code database_unavailable), so most of the API does not work now.",
    content: errorContent({
      noAnswer: errorExample("No answer", "database_unavailable", "The database does not answer"),
    }),
  },
  Overloaded: {
    description: text(
      "The database has more to do than it can do at the moment (code overloaded). Wait the number of seconds in",
      "Retry-After (also details.retry_after), then send the import again: what is in stays as it is. See Errors in the API description.",
    ),
    headers: {
      "Retry-After": { description: "Seconds to wait before sending the request again.", schema: { type: "integer", minimum: 1 } },
    },
    content: errorContent({
      overloaded: errorExample(
        "Too much at once",
        "overloaded",
        "The database has too much to do at the moment. Wait 10 seconds, and look whether a change went in before you make it again.",
        { retry_after: 10 },
      ),
    }),
  },
  StorageUnavailable: {
    description: "This instance has no R2 bucket bound, which screenshots and deliveries need (code storage_unavailable).",
    content: errorContent({
      noBucket: errorExample("No R2 binding", "storage_unavailable", "R2 binding is not configured"),
    }),
  },
  MachineTranslationFailed: {
    description: text(
      "The translation model did not answer (code mt_unavailable), and nothing was stored. Retry later. details.key",
      "names the first string of the call; when the calls without it work, pass it over with skip_keys.",
    ),
    content: errorContent({
      modelError: errorExample(
        "Model call failed",
        "mt_unavailable",
        "Machine translation backend failed: upstream timeout",
      ),
    }),
  },
  MachineTranslationUnavailable: {
    description: "This instance has no Workers AI binding, or a daily limit of 0 turns machine translation off (code mt_unavailable).",
    content: errorContent({
      noBinding: errorExample("No AI binding", "mt_unavailable", "Workers AI binding is not configured"),
      off: errorExample("Turned off", "mt_unavailable", "Machine translation is turned off on this instance (MT_DAILY_CHAR_LIMIT is 0)"),
    }),
  },
  PlanLimit: {
    description: text(
      "The request needs more than the project owner's plan allows (code plan_limit), on an instance with plans:",
      "details.limit is words (the words stored in all of the account's projects), credits (AI credits for",
      "machine translation), api_keys (API keys in one project) or seats (people on the account's team and",
      "pending invites, one seat each). details also holds the plan, what is used, what the plan allows (null is",
      "unlimited), what the request needed and upgrade_url, the dashboard's Plan page. Nothing was written.",
      "Make room (delete or shorten translations, revoke a key, cancel an invite), buy credits or seats, or",
      "upgrade the plan, then send the request again. See Plans in the API description.",
    ),
    content: errorContent({
      words: errorExample(
        "Words limit",
        "plan_limit",
        "This change would add 120 words, but the account that owns this project stores 19,950 of the 20,000 words its Free plan allows. Upgrade the plan, or delete or shorten translations to make room; reading, exporting and deleting still work.",
        { limit: "words", plan: "free", used: 19950, allowed: 20000, needed: 120, upgrade_url: "https://locodeck.example.com/#/billing" },
      ),
      credits: errorExample(
        "AI credits used up",
        "plan_limit",
        "Machine translation needs 42 AI credits, but the account that owns this project has 0 left. Buy a credit pack or upgrade the plan; the Free plan's 100 monthly credits renew every month.",
        { limit: "credits", plan: "free", used: 100, allowed: 100, needed: 42, upgrade_url: "https://locodeck.example.com/#/billing" },
      ),
      apiKeys: errorExample(
        "API keys per project",
        "plan_limit",
        "This project already has 1 API key, the most the Free plan allows per project. Revoke a key or upgrade the plan to add another.",
        { limit: "api_keys", plan: "free", used: 1, allowed: 1, needed: 1, upgrade_url: "https://locodeck.example.com/#/billing" },
      ),
      seats: errorExample(
        "No free seat",
        "plan_limit",
        "All 2 seats are in use: each person on the team and each pending invite holds one. Add a seat on the Plan page or cancel a pending invite.",
        { limit: "seats", plan: "plus", used: 2, allowed: 2, needed: 1, upgrade_url: "https://locodeck.example.com/#/billing" },
      ),
      seatsOnFree: errorExample(
        "Inviting on Free",
        "plan_limit",
        "Inviting people needs the Plus or Pro plan: each person on a team holds a seat, which those plans sell. Upgrade on the Plan page, then add a seat for each person.",
        { limit: "seats", plan: "free", used: 0, allowed: 0, needed: 1, upgrade_url: "https://locodeck.example.com/#/billing" },
      ),
      noSeatsYet: errorExample(
        "Inviting on Plus or Pro before buying a seat",
        "plan_limit",
        "The Plus plan has no seats yet: each person on a team and each pending invite holds one. Add a seat on the Plan page to invite someone.",
        { limit: "seats", plan: "plus", used: 0, allowed: 0, needed: 1, upgrade_url: "https://locodeck.example.com/#/billing" },
      ),
    }),
  },
  BillingDisabled: {
    description: "This instance does not sell plans (code billing_disabled): Polar is not configured, and no plan limits apply.",
    content: errorContent({
      disabled: errorExample("Billing off", "billing_disabled", "Billing is off on this instance: it has no plans to buy"),
    }),
  },
  BillingUnavailable: {
    description: text(
      "Polar, the payment provider, could not be reached or refused the request (code billing_unavailable).",
      "Nothing changed, unless the operation says otherwise. Try again in a minute. details.unconfirmed is true",
      "when Polar was asked for a change that is billed at once and did not say whether it made it: the card may",
      "have been charged, and GET /v1/billing shows the change once Polar reports it. The same request sent",
      "again charges nothing twice.",
    ),
    content: errorContent({
      unreachable: errorExample(
        "Polar did not answer",
        "billing_unavailable",
        "Polar, the payment provider, could not be reached. Try again in a minute.",
      ),
      unconfirmed: errorExample(
        "Polar did not say whether it made the change",
        "billing_unavailable",
        "Polar, the payment provider, did not say whether the change went through, so the card may have been charged. Look at the plan again before you repeat it.",
        { unconfirmed: true },
      ),
    }),
  },
  SeatsConflict: {
    description: text(
      "The seats cannot change as asked (code conflict), and nothing was billed or credited: seats are not for",
      "sale on this account (the message says why), seats is below the seats in use (details.used), the member",
      "seats in Polar now differ from expected (details.purchased: the count Polar has, which the account now",
      "shows; confirm the change again from it), the subscription has another plan than plan says or is paid",
      "another way than interval says (details.plan and details.interval: what it has now, with",
      "details.purchased), seats equals the seats bought, or the card could not be",
      "charged for the seats to add, so none were added: choose another card in the customer portal, then send",
      "the request again.",
    ),
    content: errorContent({
      notForSale: errorExample(
        "Seats not for sale",
        "conflict",
        "Seats are bought with a Plus or Pro subscription, which this account does not have. Upgrade first.",
      ),
      inUse: errorExample(
        "Below the seats in use",
        "conflict",
        "2 people hold seats (team members and pending invites). Remove someone or cancel an invite before lowering seats to 1.",
        { used: 2 },
      ),
      changedInPolar: errorExample(
        "Changed in Polar since it was confirmed",
        "conflict",
        "The subscription has 2 seats in Polar for the people you invite, not the count this change was confirmed from. Check the count and confirm again.",
        { purchased: 2 },
      ),
      otherPrice: errorExample(
        "Priced on another plan or interval",
        "conflict",
        "The subscription is now Plus, paid by the year, not what this change was confirmed for. Check the price and confirm again.",
        { plan: "plus", interval: "year", purchased: 2 },
      ),
      unchanged: errorExample("The seats bought already", "conflict", "The subscription already has 3 seats for the people you invite."),
      notCharged: errorExample("The card could not be charged", "conflict", CARD_NOT_CHARGED),
    }),
  },
  CheckoutConflict: {
    description: text(
      "Nothing was bought or switched (code conflict; the message says why): the account is on that plan and",
      "interval with no switch that waits, its subscription already changes to them, or it is set to end; the plan would do something else",
      "now than expected says (details.effective), or a switch that applies at once finds other member seats in",
      "Polar than seats says (details.purchased), so confirm it again; the card could not be charged for",
      "a switch that applies at once, so choose another in the customer portal, then send the request again; or",
      "Polar does not take the account's email address, so no checkout can open for it.",
    ),
    content: errorContent({
      current: errorExample("The plan it is on", "conflict", "This account is already on Pro, paid by the month."),
      scheduled: errorExample(
        "Already scheduled",
        "conflict",
        "The subscription already changes to Plus, paid by the month, at the end of this period.",
      ),
      ending: errorExample(
        "Set to end",
        "conflict",
        "The subscription ends at the end of this period. Keep it on the Plan page first, then change the plan.",
      ),
      notAsConfirmed: errorExample(
        "It would do something else than was confirmed",
        "conflict",
        "The plan has changed since this was confirmed, so nothing was charged. Check it and confirm again.",
        { effective: "now" },
      ),
      otherSeats: errorExample(
        "Priced for other seats",
        "conflict",
        "The subscription has 7 seats in Polar for the people you invite, not the count this change was confirmed from. Check the count and confirm again.",
        { purchased: 7 },
      ),
      notCharged: errorExample("The card could not be charged", "conflict", CARD_NOT_CHARGED),
      address: errorExample(
        "An address Polar does not take",
        "conflict",
        "Polar, the payment provider, does not take this account's email address: either it receives no mail, or another customer there has it. Try again in a minute, or ask whoever runs this instance.",
      ),
    }),
  },
  WebhookSignatureInvalid: {
    description: text(
      "The webhook-signature header does not match the body for this webhook-id and webhook-timestamp, a header",
      "is missing, or the timestamp is more than 5 minutes from now (code unauthorized). Nothing was recorded.",
    ),
    content: errorContent({
      signature: errorExample(
        "Signature mismatch",
        "unauthorized",
        "The webhook-id, webhook-timestamp and webhook-signature headers do not match the body",
      ),
      stale: errorExample("Old timestamp", "unauthorized", "The webhook timestamp is more than 5 minutes from now"),
    }),
  },
};

// ---------- paths ----------

const LIMIT_100: JsonObject = {
  name: "limit",
  in: "query",
  required: false,
  description: "Rows per page.",
  schema: { type: "integer", minimum: 1, maximum: 100, default: 50 },
};
const EXAMPLE_NOTIFICATION_SETTINGS: JsonObject = { email: { mention: true, reply: false, guide: true, news: false }, email_status: "on", projects: { "demo-app": "all", "old-app": "none" } };
const htmlPage = (description: string): JsonObject => ({ description, content: { "text/html": { schema: { type: "string" } } } });
const OK_RESPONSE: JsonObject = { "200": responseRef("Ok") };
const slugParameter = parameterRef("ProjectSlug");

const paths: JsonObject = {
  "/v1/health": {
    get: operation({
      operationId: "getHealth",
      tag: "Health",
      summary: "Check service health",
      description: "Returns ok and the version of this locodeck instance. Use it as a liveness probe. No side effects.",
      access: PUBLIC,
      responses: { "200": jsonResponse("The service is up.", schemaRef("Health"), { ok: true, version: VERSION }) },
    }),
  },
  "/v1/health/db": {
    get: operation({
      operationId: "getDatabaseHealth",
      tag: "Health",
      summary: "Check the database",
      description: text(
        "Reads from the database and returns ok, or 503 when it does not answer. GET /v1/health answers without the",
        "database, so together they tell which of the two is down. No side effects.",
      ),
      access: PUBLIC,
      extraResponses: { "503": responseRef("DatabaseUnavailable") },
      responses: OK_RESPONSE,
    }),
  },
  "/v1/openapi.json": {
    get: operation({
      operationId: "getOpenApiDocument",
      tag: "Health",
      summary: "Get the OpenAPI document",
      description: text(
        "Returns this OpenAPI 3.1 description of the /v1 API. servers[0].url is the origin the request was sent to,",
        "so clients and agents generated from it talk to the instance that served it. No side effects.",
      ),
      access: PUBLIC,
      responses: {
        "200": jsonResponse("This document.", schemaRef("OpenApiDocument"), {
          openapi: "3.1.0",
          info: { title: "locodeck API", version: VERSION },
          servers: [{ url: "https://locodeck.example.com" }],
          paths: {},
          components: {},
        }),
      },
    }),
  },
  "/v1/me": {
    get: operation({
      operationId: "getMe",
      tag: "Auth",
      summary: "Get the current user",
      description: "Returns the account that owns the PAT. Handy to check that a token works. No side effects.",
      access: USER_ONLY,
      errors: [404],
      responses: {
        "200": jsonResponse(
          "The current user.",
          { type: "object", required: ["user"], properties: { user: schemaRef("UserProfile") } },
          { user: { ...EXAMPLE_USER, language: "vi", created_at: T1 } },
        ),
      },
    }),
    patch: operation({
      operationId: "updateMe",
      tag: "Auth",
      summary: "Change the current user",
      description: text(
        "Stores the language of the account, in which it gets its emails and opens the dashboard in a new browser.",
        "Apps connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      requestBody: jsonBody("ProfileUpdateRequest", { language: "vi" }),
      errors: [400],
      responses: {
        "200": jsonResponse(
          "The user as it is now.",
          { type: "object", required: ["user"], properties: { user: schemaRef("UserProfile") } },
          { user: { ...EXAMPLE_USER, language: "vi", created_at: T1 } },
        ),
      },
    }),
    delete: operation({
      operationId: "deleteAccount",
      tag: "Auth",
      summary: "Delete the account",
      description: text(
        "Deletes the signed-in account for good, once its password or a login code sent to its address confirms it.",
        "A connected provider does so only for an account without a password on an instance that sends no login",
        "codes. Everything goes: every project it owns with all",
        "keys, translations, screenshots, API keys and webhooks in them, its team and invites, its place in other",
        "people's projects, and all of its tokens and connected apps. People who worked in its projects lose them",
        "at once. On an instance with plans, the subscription ends now and nothing is refunded; when Polar cannot",
        "end it, or a provider that should confirm does not answer, the answer is 502 and nothing is deleted. In other people's projects the account's translations",
        "stay, and the API keys and webhooks it created there stay paused until the owner deletes them. The email",
        "address is free to sign up again. Every try counts against the sign-in limit of the client address.",
        "Apps connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      requestBody: jsonBody("AccountDeleteRequest", { password: "correct-horse-42" }),
      errors: [400],
      responses: OK_RESPONSE,
      extraResponses: {
        "403": responseRef("AccountDeleteForbidden"),
        "410": responseRef("LoginCodeExpired"),
        "502": responseRef("BillingUnavailable"),
      },
    }),
  },
  "/v1/auth/config": {
    get: operation({
      operationId: "getAuthConfig",
      tag: "Auth",
      summary: "Get sign-in settings",
      description: text(
        "Tells the pages before sign-in whether this instance asks for a Cloudflare Turnstile browser check at",
        "sign-up, and with which site key, whether it sells plans (billing), whether it can email a password reset",
        "link and a login code, whether new people get emails that help them start, which providers people can sign in with, whose models AI translation asks, and who",
        "runs it. No side effects.",
      ),
      access: PUBLIC,
      responses: {
        "200": jsonResponse("Sign-in settings.", schemaRef("AuthConfig"), {
          turnstile_site_key: null,
          billing: false,
          password_reset: true,
          email_code: true,
          guide_emails: true,
          providers: [
            {
              id: "github",
              name: "GitHub",
              authorize_url:
                "https://github.com/login/oauth/authorize?client_id=Iv1.example&redirect_uri=https%3A%2F%2Flocodeck.example.com%2Fv1%2Fauth%2Fproviders%2Fgithub%2Fcallback&response_type=code&scope=user%3Aemail&prompt=select_account",
            },
          ],
          ai_makers: ["anthropic", "openai", "google"],
          site: null,
        }),
      },
    }),
  },
  "/v1/auth/signup": {
    post: operation({
      operationId: "signup",
      tag: "Auth",
      summary: "Create an account",
      description: text(
        "Creates a user account and returns a new user PAT (named signup) for it.",
        "Not idempotent: signing up again with the same email returns 409. When GET /v1/auth/config returns a",
        "turnstile_site_key, the request needs turnstile_token from the Turnstile",
        "widget: without one it gets 400, with one that does not pass 403. Sign-ups therefore happen in a browser",
        "on such instances. Sign-ups pause with 429 quota_exceeded once the instance has used up its daily write",
        "budget (see Rate limits).",
      ),
      access: PUBLIC,
      requestBody: jsonBody("SignupRequest", { email: "ana@example.com", password: "correct-horse-42", name: "Ana" }),
      errors: [400, 409],
      responses: {
        "201": jsonResponse("Account created.", schemaRef("AuthSession"), { user: EXAMPLE_USER, token: EXAMPLE_PAT }),
      },
      extraResponses: { "403": responseRef("CaptchaFailed"), "503": responseRef("SignupUnavailable") },
    }),
  },
  "/v1/auth/login": {
    post: operation({
      operationId: "login",
      tag: "Auth",
      summary: "Log in with email and password",
      description: text(
        "Checks the password and issues a new user PAT (named login). Every call creates another token, so keep",
        "and reuse the token instead of logging in repeatedly, and revoke tokens you no longer need.",
        "Wrong email or password returns 401.",
      ),
      access: PUBLIC,
      requestBody: jsonBody("LoginRequest", { email: "ana@example.com", password: "correct-horse-42" }),
      errors: [400, 401],
      responses: {
        "200": jsonResponse("Logged in.", schemaRef("AuthSession"), { user: EXAMPLE_USER, token: EXAMPLE_PAT }),
      },
    }),
  },
  "/v1/auth/password/forgot": {
    post: operation({
      operationId: "requestPasswordReset",
      tag: "Auth",
      summary: "Email a password reset link",
      description: text(
        "Emails the account with this address a link that sets a new password. The link works once, for an hour.",
        "The answer is the same whether an account has the address or not, and so is the time it takes. An account",
        "gets a link at most every 2 minutes and 5 a day; more requests answer the same and send nothing.",
        "So does the instance once it has sent all the links it may in 24 hours. The limit of the client address is",
        "5 requests a minute.",
      ),
      access: PUBLIC,
      requestBody: jsonBody("PasswordForgotRequest", { email: "ana@example.com" }),
      errors: [400],
      responses: OK_RESPONSE,
      extraResponses: { "503": responseRef("PasswordResetUnavailable") },
    }),
  },
  "/v1/auth/password/reset": {
    post: operation({
      operationId: "resetPassword",
      tag: "Auth",
      summary: "Set a new password with a reset link",
      description: text(
        "Sets the account's password with the token of an emailed link and signs in, returning a new user PAT",
        "(named login). It uses up the link and every other link sent to the account, and ends all other access to",
        "it: every sign-in and personal token gets 401 from now on, Google and GitHub are disconnected, and connected",
        "apps have to be connected again. Project API keys keep working.",
      ),
      access: PUBLIC,
      requestBody: jsonBody("PasswordResetRequest", { token: RESET_TOKEN, password: "correct-horse-43" }),
      errors: [400],
      responses: {
        "200": jsonResponse("Password set, signed in.", schemaRef("AuthSession"), { user: EXAMPLE_USER, token: EXAMPLE_PAT }),
      },
      extraResponses: { "410": responseRef("PasswordResetExpired") },
    }),
  },
  "/v1/auth/code": {
    post: operation({
      operationId: "requestLoginCode",
      tag: "Auth",
      summary: "Email a login code",
      description: text(
        "Emails 6 digits that sign in without a password. The answer is the same whether an account has the address",
        "or not, and so is the time it takes; an address without an account gets an email only with signup. The code",
        "works for ten minutes, once, together with the request in this answer. One client address gets a code for",
        "one address every 30 seconds, 10 for it in 24 hours and 20 in all; one address gets 30 from everywhere.",
        "Past that the answer is 429 rate_limited, and 429 quota_exceeded once the instance has sent all the codes",
        "it may in 24 hours, half of which sign-ups may take. The limit of the client address is 5 requests a minute.",
      ),
      access: PUBLIC,
      requestBody: jsonBody("LoginCodeRequest", { email: "ana@example.com" }),
      errors: [400],
      responses: {
        "200": jsonResponse("Accepted.", schemaRef("LoginCodeSent"), { request: RESET_TOKEN, expires_in: 600 }),
      },
      extraResponses: { "403": responseRef("CaptchaFailed"), "503": responseRef("LoginCodeUnavailable") },
    }),
  },
  "/v1/auth/code/verify": {
    post: operation({
      operationId: "verifyLoginCode",
      tag: "Auth",
      summary: "Sign in with a login code",
      description: text(
        "Trades an emailed code for a new user PAT (named login), or, for a code asked for with signup and an",
        "address without an account, makes an account without a password (its PAT is named signup). The first time a",
        "code opens an account whose address nobody proved yet, the answer is 409 confirm_access and the request has",
        "to be repeated with other_access. A code has 5 tries.",
      ),
      access: PUBLIC,
      requestBody: jsonBody("LoginCodeVerifyRequest", { request: RESET_TOKEN, code: "482913" }),
      errors: [400],
      responses: {
        "200": jsonResponse("Signed in.", schemaRef("NewSession"), { user: EXAMPLE_USER, token: EXAMPLE_PAT, created: false }),
      },
      extraResponses: {
        "403": responseRef("LoginCodeRefused"),
        "409": responseRef("AccessQuestion"),
        "410": responseRef("LoginCodeExpired"),
        "503": responseRef("ReadOnlyInstance"),
      },
    }),
  },
  "/v1/auth/providers/{provider}/callback": {
    parameters: [parameterRef("ProviderPath")],
    get: operation({
      operationId: "providerCallback",
      tag: "Auth",
      summary: "Come back from a provider",
      description: text(
        "Where Google and GitHub send the browser: the address to register there. It passes code, state and error on",
        "to the dashboard's page /#/continue, which finishes with POST /v1/auth/providers/{provider}. No side effects.",
      ),
      access: PUBLIC,
      parameters: ["code", "state", "error"].map((name) => ({ name, in: "query", schema: { type: "string" }, description: "As the provider sends it." })),
      errors: [404],
      responses: {
        "302": {
          description: "On to the dashboard.",
          headers: { Location: { description: "/#/continue with the provider's answer.", schema: { type: "string" } } },
        },
      },
    }),
  },
  "/v1/auth/providers/{provider}": {
    parameters: [parameterRef("ProviderPath")],
    post: operation({
      operationId: "signInWithProvider",
      tag: "Auth",
      summary: "Sign in with Google or GitHub",
      description: text(
        "Trades the code a provider sent the browser back with for a new user PAT. People are known by the",
        "provider's own id for them. Someone new gets an account without a password when the provider vouches for",
        "their address and no account has it. The provider's tokens are not kept.",
      ),
      access: PUBLIC,
      requestBody: jsonBody("ProviderGrant", { code: "4/0AbCd", code_verifier: RESET_TOKEN }),
      errors: [400, 404],
      responses: {
        "200": jsonResponse("Signed in.", schemaRef("NewSession"), { user: EXAMPLE_USER, token: EXAMPLE_PAT, created: true }),
      },
      extraResponses: {
        "403": responseRef("ProviderRefused"),
        "409": responseRef("AccountExists"),
        "410": responseRef("ProviderExpired"),
        "502": responseRef("ProviderUnavailable"),
        "503": responseRef("ReadOnlyInstance"),
      },
    }),
  },
  "/v1/auth/methods": {
    get: operation({
      operationId: "getSignInMethods",
      tag: "Auth",
      summary: "List the ways into the account",
      description: "Which ways lead into the signed-in account. No side effects. Apps connected through OAuth cannot call this operation.",
      access: USER_ONLY,
      responses: { "200": jsonResponse("The ways in.", schemaRef("SignInMethods"), EXAMPLE_METHODS) },
      extraResponses: { "403": responseRef("Forbidden") },
    }),
  },
  "/v1/auth/methods/{provider}": {
    parameters: [parameterRef("ProviderPath")],
    post: operation({
      operationId: "connectProvider",
      tag: "Auth",
      summary: "Connect Google or GitHub",
      description: text(
        "Connects the account at the provider, so that it opens this one from now on. It takes a sign-in from the",
        "last 15 minutes: any other token gets 403 sign_in_again, a personal token always. An account has at most",
        "one of each provider. Connecting the same one again changes nothing. Apps connected through OAuth cannot",
        "call this operation.",
      ),
      access: USER_ONLY,
      requestBody: jsonBody("ProviderGrant", { code: "4/0AbCd", code_verifier: RESET_TOKEN }),
      errors: [400, 404],
      responses: { "200": jsonResponse("Connected.", schemaRef("SignInMethods"), EXAMPLE_METHODS) },
      extraResponses: {
        "403": responseRef("Forbidden"),
        "409": responseRef("ConnectConflict"),
        "410": responseRef("ProviderExpired"),
        "502": responseRef("ProviderUnavailable"),
      },
    }),
    delete: operation({
      operationId: "disconnectProvider",
      tag: "Auth",
      summary: "Disconnect Google or GitHub",
      description: text(
        "The provider no longer opens the account; who is signed in stays signed in. The last way into the account",
        "stays: 409 last_method. Apps connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      errors: [404, 409],
      responses: { "200": jsonResponse("Disconnected.", schemaRef("SignInMethods"), { ...EXAMPLE_METHODS, providers: [] }) },
      extraResponses: { "403": responseRef("Forbidden") },
    }),
  },
  "/v1/auth/logout": {
    post: operation({
      operationId: "logout",
      tag: "Auth",
      summary: "Revoke the current token",
      description: text(
        "Deletes the PAT sent in the Authorization header; it gets 401 from now on. The user's other PATs stay valid.",
        "No request body. With a valid token it is never rate limited, so a client that used up its allowance can",
        "still sign out.",
      ),
      access: USER_ONLY,
      responses: OK_RESPONSE,
    }),
  },
  "/v1/auth/device": {
    post: operation({
      operationId: "startDeviceLogin",
      tag: "Auth",
      summary: "Start a sign-in approved in the browser",
      description: text(
        "Starts a request for a project API key that the project's owner approves in the browser, so a CLI or an AI",
        "agent gets a key without anyone copying one. It is shaped like the OAuth device authorization grant",
        "(RFC 8628). Show the user verification_uri_complete and user_code: they open the link while signed in,",
        "check that the page shows the same code, and approve or deny. Meanwhile call POST /v1/auth/device/token",
        "with device_code every interval seconds. The request expires after 15 minutes. The key gets the read and",
        "write scopes on the named project only. Not idempotent: every call starts another request. Starting counts",
        "against the sign-in limit of the client address (5 requests a minute) and pauses with sign-ups while the",
        "instance's daily write budget is used up.",
      ),
      access: PUBLIC,
      requestBody: jsonBody("DeviceLoginStartRequest", { project: "my-app", client_name: "locodeck CLI on build-box" }),
      errors: [400],
      responses: {
        "201": jsonResponse("Request started.", schemaRef("DeviceLoginStarted"), {
          device_code: EXAMPLE_DEVICE_CODE,
          user_code: "BCDF-GHJK",
          verification_uri: "https://locodeck.example.com/device",
          verification_uri_complete: "https://locodeck.example.com/device?code=BCDF-GHJK",
          expires_in: 900,
          expires_at: T3,
          interval: 5,
          project: "my-app",
          scopes: ["read", "write"],
        }),
      },
      extraResponses: { "503": responseRef("ReadOnlyInstance") },
    }),
  },
  "/v1/auth/device/token": {
    post: operation({
      operationId: "collectDeviceLogin",
      tag: "Auth",
      summary: "Collect the key of an approved sign-in",
      description: text(
        "Asks whether the request from POST /v1/auth/device was decided. 202: still pending, ask again after",
        "interval seconds. 200: approved; the response holds the new project API key, created now and handed out",
        "this once, and the request is used up. 403 access_denied: the owner or a member denied it, or the",
        "member who approved it has no access to the project now or may not edit it any more, in which case no key is",
        "made and none of the",
        "project's keys is taken. 410 expired: it expired,",
        "was already collected, or the device code is unknown. While pending, a call only reads, so asking costs",
        "the instance no writes; it still counts against the client address's allowance. 402 plan_limit: on an",
        "instance with plans, the project got as many API keys as its owner's plan allows after the approval;",
        "the request stays approved, so asking again works once the owner revokes a key, until it expires.",
      ),
      access: PUBLIC,
      requestBody: jsonBody("DeviceLoginTokenRequest", { device_code: EXAMPLE_DEVICE_CODE }),
      errors: [400, 402],
      responses: {
        "200": jsonResponse("Approved: the new key.", schemaRef("DeviceLoginApproved"), {
          status: "approved",
          key: EXAMPLE_PROJECT_KEY,
          key_id: API_KEY_ID,
          name: "locodeck CLI on build-box",
          scopes: ["read", "write"],
          project: { slug: "my-app", name: "My app" },
        }),
        "202": jsonResponse("Not decided yet.", schemaRef("DeviceLoginPending"), {
          status: "pending",
          interval: 5,
          expires_at: T3,
        }),
      },
      extraResponses: { "403": responseRef("DeviceLoginDenied"), "410": responseRef("DeviceLoginExpired") },
    }),
  },
  "/v1/auth/device/{code}": {
    parameters: [parameterRef("DeviceUserCode")],
    get: operation({
      operationId: "getDeviceLogin",
      tag: "Auth",
      summary: "Look up a sign-in request by its code",
      description: text(
        "Returns the request a code names, for the approval page: what the client calls itself, the scopes and the",
        "project it asked for. project is null unless the signed-in user owns that project or works in it as an",
        "active member of the owner's team, since only they can decide. 404 once the request expired or was",
        "collected. A signed-in account can check 10 codes a minute. No side effects. Apps connected through OAuth",
        "cannot call this operation.",
      ),
      access: USER_ONLY,
      errors: [400, 403, 404],
      responses: {
        "200": jsonResponse("The request.", schemaRef("DeviceLogin"), {
          user_code: "BCDF-GHJK",
          status: "pending",
          client_name: "locodeck CLI on build-box",
          scopes: ["read", "write"],
          requested_project: "my-app",
          project: { slug: "my-app", name: "My app" },
          created_at: T2,
          expires_at: T3,
        }),
      },
    }),
  },
  "/v1/auth/device/{code}/approve": {
    parameters: [parameterRef("DeviceUserCode")],
    post: operation({
      operationId: "approveDeviceLogin",
      tag: "Auth",
      summary: "Approve a sign-in request",
      description: text(
        "Lets the client collect a project API key for the project it named, with the read and write scopes.",
        "The project's owner and the active members of its team who may edit the project can approve: a member with a",
        "lesser right gets 403 and the request stays open, anyone else gets 404, as for the",
        "project itself, and a member whose access is paused gets 403 seat_suspended. The key is recorded as",
        "created by whoever approved it: one a member approved works only while that member has access to the",
        "project (see createApiKey). Approve only a request you started yourself, when the client shows",
        "the same code. The client has at least 5 more minutes to collect the key. A request is decided once:",
        "deciding again gets 409. No request body. Apps connected through OAuth cannot call this operation. On an",
        "instance with plans, approving is refused with 402 plan_limit while the project has as many API keys as",
        "the owner's plan allows; denying works.",
      ),
      access: USER_ONLY,
      right: "edit",
      errors: [400, 402, 403, 404, 409],
      responses: {
        "200": jsonResponse("Approved.", schemaRef("DeviceLoginDecision"), {
          status: "approved",
          user_code: "BCDF-GHJK",
          client_name: "locodeck CLI on build-box",
          scopes: ["read", "write"],
          project: { slug: "my-app", name: "My app" },
        }),
      },
    }),
  },
  "/v1/auth/device/{code}/deny": {
    parameters: [parameterRef("DeviceUserCode")],
    post: operation({
      operationId: "denyDeviceLogin",
      tag: "Auth",
      summary: "Deny a sign-in request",
      description: text(
        "Refuses the request: the client gets 403 access_denied and no key is made. The project's owner and the",
        "active members of its team can deny; anyone else gets 404. A request is decided once: deciding again gets",
        "409. No request body. Apps connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      errors: [400, 403, 404, 409],
      responses: {
        "200": jsonResponse("Denied.", schemaRef("DeviceLoginDecision"), {
          status: "denied",
          user_code: "BCDF-GHJK",
          client_name: "locodeck CLI on build-box",
          scopes: ["read", "write"],
          project: { slug: "my-app", name: "My app" },
        }),
      },
    }),
  },
  "/v1/auth/tokens": {
    get: operation({
      operationId: "listTokens",
      tag: "Tokens",
      summary: "List personal access tokens",
      description: text(
        "Lists the user's PATs, newest first, including the one used for this request.",
        "Only metadata is returned, never token values. Not paginated.",
      ),
      access: USER_ONLY,
      responses: {
        "200": jsonResponse("The user's PATs.", listOf("Token"), {
          data: [
            { id: TOKEN_ID, name: "ci", created_at: T2, last_used_at: null, current: false },
            { id: "c3e5a7b9-4d6f-4b8c-8e2a-8f0b2d4e6a59", name: "signup", created_at: T1, last_used_at: T3, current: true },
          ],
        }),
      },
    }),
    post: operation({
      operationId: "createToken",
      tag: "Tokens",
      summary: "Create a personal access token",
      description: text(
        "Creates another PAT for a script, CI job or agent. The token acts as the user, with full access to every",
        "project the user owns; prefer a project API key when one project and limited scopes are enough.",
        "The value is returned only in this response. Not idempotent.",
      ),
      access: USER_ONLY,
      requestBody: jsonBody("TokenCreateRequest", { name: "ci" }, false),
      errors: [400],
      responses: {
        "201": jsonResponse("Token created.", schemaRef("TokenCreated"), { id: TOKEN_ID, token: EXAMPLE_PAT }),
      },
    }),
  },
  "/v1/auth/tokens/{id}": {
    parameters: [parameterRef("TokenId")],
    delete: operation({
      operationId: "deleteToken",
      tag: "Tokens",
      summary: "Revoke a personal access token",
      description: text(
        "Deletes one of the user's PATs. Requests with it get 401 from now on; deleting the token used for this",
        "request logs this client out. Returns 404 for ids that do not belong to the user.",
      ),
      access: USER_ONLY,
      errors: [404],
      responses: OK_RESPONSE,
    }),
  },
  "/v1/projects": {
    get: operation({
      operationId: "listProjects",
      tag: "Projects",
      summary: "List projects",
      description: text(
        "Lists the projects the user owns and the projects of other owners the user works in as a member of their",
        "team, newest first. role tells which, permission and languages what the user may do there, and owner names",
        "whose plan the project uses. A member project whose",
        "access is paused for want of seats is listed with suspended true, so a client can explain it. Not",
        "paginated. No side effects.",
      ),
      access: USER_ONLY,
      responses: {
        "200": jsonResponse("The user's projects.", listOf("ProjectSummary"), {
          data: [
            {
              id: PROJECT_ID,
              slug: "demo-app",
              name: "Demo App",
              created_at: T2,
              role: "owner",
              permission: "manage",
              languages: null,
              owner: { id: USER_ID, name: "Ana" },
              suspended: false,
            },
            {
              id: "d4f6b8c0-5e7a-4c9d-9f3b-9a1c3e5f7d60",
              slug: "shop",
              name: "Shop",
              created_at: T1,
              role: "member",
              permission: "translate",
              languages: ["vi"],
              owner: { id: MEMBER_ID, name: "Binh" },
              suspended: false,
            },
          ],
        }),
      },
    }),
    post: operation({
      operationId: "createProject",
      tag: "Projects",
      summary: "Create a project",
      description: text(
        "Creates a project owned by the user together with its base language (default en).",
        "When slug is omitted it is derived from the name, with a number when another project on this instance",
        "has that one; read it from the answer. Returns 409 only for a slug that was sent and is taken by any",
        "project on this instance. Not idempotent.",
      ),
      access: USER_ONLY,
      requestBody: jsonBody("ProjectCreateRequest", { name: "Demo App", slug: "demo-app", base_language: "en" }),
      errors: [400, 409],
      responses: {
        "201": jsonResponse("Project created.", schemaRef("ProjectCreated"), {
          id: PROJECT_ID,
          slug: "demo-app",
          name: "Demo App",
          base_language: "en",
          created_at: T1,
        }),
      },
    }),
  },
  "/v1/memory": {
    get: operation({
      operationId: "listMemoryEntries",
      tag: "Translation memory",
      summary: "List the entries that came from files",
      description: text(
        "Lists the entries of the memory that the signed-in user imported from TMX files, newest first. The texts of",
        "their projects are in the memory too, but not in this list. No side effects.",
      ),
      access: USER_ONLY,
      parameters: [
        { name: "search", in: "query", required: false, description: "Only entries with this in one of their two texts.", schema: { type: "string", maxLength: 500 }, example: "bus" },
        { name: "language", in: "query", required: false, description: "Only translations into this language.", schema: { type: "string" }, example: "vi" },
        parameterRef("Limit"),
        parameterRef("Cursor"),
      ],
      errors: [400],
      responses: {
        "200": jsonResponse("One page of entries.", schemaRef("MemoryPage"), {
          data: [{ id: MEMORY_ID, source_language: "en", source: "Find your buses", language: "vi", text: "Tìm xe buýt của bạn", file: "old-tool.tmx", updated_at: T1 }],
          next_cursor: null,
          total: 1,
          max: 50000,
        }),
      },
    }),
    delete: operation({
      operationId: "deleteMemoryEntries",
      tag: "Translation memory",
      summary: "Delete entries that came from files",
      description: "Deletes entries by their IDs, or all of the signed-in user's. Cannot be undone, so a connected app gets a 403; an export keeps a copy. The texts of projects are not touched.",
      access: USER_ONLY,
      requestBody: jsonBodyExamples("MemoryDeleteRequest", {
        some: { summary: "One entry", value: { ids: [MEMORY_ID] } },
        all: { summary: "Every entry", value: { all: true } },
      }),
      errors: [400, 403],
      responses: { "200": jsonResponse("How many went.", schemaRef("MemoryDeleted"), { deleted: 1 }) },
    }),
  },
  "/v1/memory/import": {
    post: operation({
      operationId: "importMemory",
      tag: "Translation memory",
      summary: "Import a TMX file",
      description: text(
        "Puts the translations of a TMX 1.4 file into the memory of the signed-in user, where they count as approved. They",
        "are for all of the user's projects, and for everybody who works in one. A file has at most 10,000 translations",
        "(400) and an account 50,000 entries: a file that would pass that returns 409, and nothing of it is stored. Of",
        "several translations of one text into one language, the newest counts. Idempotent.",
      ),
      access: USER_ONLY,
      requestBody: jsonBody("MemoryImportRequest", { data: EXAMPLE_TMX, name: "old-tool.tmx", conflict: "keep" }),
      errors: [400, 403, 409],
      responses: {
        "200": jsonResponse("What became of the file.", schemaRef("MemoryImportResult"), { name: "old-tool.tmx", added: 1, replaced: 0, kept: 0, unread: [], unformatted: 0, total: 1 }),
      },
    }),
  },
  "/v1/memory/export": {
    get: operation({
      operationId: "exportMemory",
      tag: "Translation memory",
      summary: "Export the memory as a TMX file",
      description: text(
        "Writes a TMX 1.4 file with the approved translations of the signed-in user's projects that share their texts,",
        "and the entries that came from files. With project it has the approved translations of that project alone, which",
        "only its owner gets (403). No side effects. It counts as five reads toward the rate limit.",
      ),
      access: USER_ONLY,
      parameters: [
        { name: "project", in: "query", required: false, description: "Slug of a project of the caller.", schema: { type: "string" }, example: "demo-app" },
        { name: "language", in: "query", required: false, description: "Only translations into this language.", schema: { type: "string", maxLength: 20 }, example: "vi" },
      ],
      errors: [400, 403, 404],
      responses: {
        "200": {
          description: "The file, as an attachment named after the project, or memory.tmx.",
          content: { "application/x-tmx+xml": { schema: { type: "string" }, example: EXAMPLE_TMX } },
        },
      },
    }),
  },
  "/v1/projects/{slug}": {
    parameters: [slugParameter],
    get: operation({
      operationId: "getProject",
      tag: "Projects",
      summary: "Get a project",
      description: text(
        "Returns the project settings, its languages (base language first), its number of keys, what the",
        "credential that asks may do in it, the caller's role in it and its owner.",
      ),
      access: projectKey(),
      errors: [404],
      responses: {
        "200": jsonResponse("The project.", schemaRef("Project"), {
          id: PROJECT_ID,
          slug: "demo-app",
          name: "Demo App",
          about: "A bus ticket app for students. Friendly and short.",
          auto_mt: false,
          memory_fill: true,
          shares_memory: true,
          checks: { ...DEFAULT_SEVERITIES, spelling: "error" },
          languages: [
            { tag: "en", name: "English", is_base: true, note: "", checks: {} },
            { tag: "vi", name: "Tiếng Việt", is_base: false, note: "Say bạn, never quý khách.", checks: { case_mismatch: "off" } },
          ],
          key_count: 2,
          access: { scopes: ["read", "write"], permission: "manage", languages: null },
          role: "owner",
          owner: { name: "Ana" },
        }),
      },
    }),
    patch: operation({
      operationId: "updateProject",
      tag: "Projects",
      summary: "Update project settings",
      description: text(
        "Renames the project, says what its app is (about), turns auto_mt on or off, says what the memory does with its",
        "texts (memory_fill, shares_memory) or how much its checks matter (checks). Send at least one of these",
        "fields; an empty name counts as absent. The slug cannot be changed. Members with the right to manage may",
        "change all of it but the name; renaming takes the owner (403 forbidden otherwise). Idempotent.",
      ),
      access: USER_ONLY,
      right: "manage",
      requestBody: jsonBody("ProjectUpdateRequest", { about: "A bus ticket app for students. Friendly and short.", auto_mt: true, checks: { missing_number: "off", spelling: null } }),
      errors: [400, 403, 404],
      responses: OK_RESPONSE,
    }),
    delete: operation({
      operationId: "deleteProject",
      tag: "Projects",
      summary: "Delete a project",
      description: text(
        "Permanently deletes the project and everything in it: languages, keys, translations and their history,",
        "screenshots including the stored images, API keys, webhooks and their delivery logs, and its members and",
        "pending invites to it (the people stay on the owner's team). Cannot be undone. Only the owner can delete",
        "it: members get 403 forbidden. On an instance with plans, the words of its translations no longer count",
        "for the owner.",
      ),
      access: USER_ONLY,
      errors: [403, 404],
      responses: OK_RESPONSE,
    }),
  },
  "/v1/projects/{slug}/api-keys": {
    parameters: [slugParameter],
    get: operation({
      operationId: "listApiKeys",
      tag: "API keys",
      summary: "List project API keys",
      description: text(
        "Lists the project's API keys, newest first, with who created each and whether it is paused. Key values",
        "are never returned again. Not paginated. The owner and members with the right to manage see every key; other",
        "members see those they created.",
      ),
      access: USER_ONLY,
      errors: [403, 404],
      responses: {
        "200": jsonResponse("The project's API keys.", listOf("ApiKey"), {
          data: [
            {
              id: API_KEY_ID,
              name: "ci",
              scopes: ["read", "write"],
              created_at: T1,
              last_used_at: T2,
              created_by: null,
              paused: false,
            },
          ],
        }),
      },
    }),
    post: operation({
      operationId: "createApiKey",
      tag: "API keys",
      summary: "Create a project API key",
      description: text(
        "Creates a key bound to this project for CI, SDKs and agents. scopes is a comma-separated string",
        "(default read,write); add translate to allow machine translation. Keys embedded in public web pages should",
        "only have read. The key value is returned only in this response. Not idempotent. On an instance with",
        "plans, a project holds at most the API keys the owner's plan allows, whoever creates it: another one gets",
        "402 plan_limit. Keys that exist keep working after a downgrade. The key is recorded as created by the",
        "caller: one a member of the owner's team creates can do what that member may do at the time, within its",
        "scopes, and works only while they have access to the project.",
        "While they do not (removed from the project or the team, left, or their seat suspended), requests with it",
        "get 401 unauthorized, or 403 seat_suspended while the seat is suspended; it is kept and works again once",
        "they have access again. Keys the owner creates always work.",
      ),
      access: USER_ONLY,
      right: "edit",
      requestBody: jsonBody("ApiKeyCreateRequest", { name: "ci", scopes: "read,write,translate" }, false),
      errors: [400, 402, 403, 404],
      responses: {
        "201": jsonResponse("API key created.", schemaRef("ApiKeyCreated"), {
          id: API_KEY_ID,
          name: "ci",
          scopes: ["read", "write", "translate"],
          key: EXAMPLE_PROJECT_KEY,
        }),
      },
    }),
  },
  "/v1/projects/{slug}/api-keys/{id}": {
    parameters: [slugParameter, parameterRef("ApiKeyId")],
    delete: operation({
      operationId: "deleteApiKey",
      tag: "API keys",
      summary: "Revoke a project API key",
      description: text(
        "Deletes the key. Requests made with it get 401 from now on. Whoever created a key can revoke it, whatever they",
        "may do in the project by then. For another one it takes the right to manage; without it the answer is 403.",
      ),
      access: USER_ONLY,
      errors: [403, 404],
      responses: OK_RESPONSE,
    }),
  },
  "/v1/projects/{slug}/members": {
    parameters: [slugParameter],
    get: operation({
      operationId: "listProjectMembers",
      tag: "Team",
      summary: "List a project's people",
      description: text(
        "Lists the project's owner first, then the members of the owner's team who work in it, in the order they",
        "were added, each with what they may do and whether their access is paused for want of seats. Email addresses are included",
        "only when the owner asks. The owner and active members can list them. Not paginated. No side effects.",
      ),
      access: USER_ONLY,
      errors: [403, 404],
      responses: {
        "200": jsonResponse("The project's people.", listOf("ProjectMember"), {
          data: [
            {
              user_id: USER_ID,
              name: "Ana",
              email: "ana@example.com",
              role: "owner",
              permission: "manage",
              languages: null,
              suspended: false,
              added_at: T1,
            },
            {
              user_id: MEMBER_ID,
              name: "Binh",
              email: "binh@example.com",
              role: "member",
              permission: "translate",
              languages: ["vi"],
              suspended: false,
              added_at: T2,
            },
          ],
        }),
      },
    }),
  },
  "/v1/projects/{slug}/members/{userId}": {
    parameters: [slugParameter, parameterRef("MemberUserId")],
    put: operation({
      operationId: "addProjectMember",
      tag: "Team",
      summary: "Add a team member to a project, or change their right",
      description: text(
        "Says what a person on the owner's team may do in this project, and adds them to it when they are not in it",
        "yet; it takes no new seat. Without a body someone who is in the project keeps their right, and someone new",
        "may manage it. Someone not on the team",
        "gets 404: invite them with POST /v1/team/invites instead. Owner only: members get 403 forbidden.",
        "Idempotent. A change takes effect at once, also for the API keys they created. Apps connected",
        "through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      requestBody: jsonBody("ProjectMemberRequest", { permission: "translate", languages: ["vi"] }, false),
      errors: [400, 403, 404],
      responses: {
        "200": jsonResponse("The person in the project.", schemaRef("ProjectMember"), {
          user_id: MEMBER_ID,
          name: "Binh",
          email: "binh@example.com",
          role: "member",
          permission: "translate",
          languages: ["vi"],
          suspended: false,
          added_at: T2,
        }),
      },
    }),
    delete: operation({
      operationId: "removeProjectMember",
      tag: "Team",
      summary: "Remove a member from a project, or leave it",
      description: text(
        "The owner removes a member from the project; a member removes themselves (leaves), also while their",
        "access is paused. A member left with none of the owner's projects leaves the owner's team, which frees",
        "their seat. Their work stays in the project; the project API keys and webhooks they created there stop",
        "working until they have access again. The owner cannot remove themselves (400); a member removing",
        "someone else gets 403 forbidden; someone not in the project gets 404. Apps connected through OAuth cannot",
        "call this operation.",
      ),
      access: USER_ONLY,
      errors: [400, 403, 404],
      responses: OK_RESPONSE,
    }),
  },
  "/v1/projects/{slug}/languages": {
    parameters: [slugParameter],
    get: operation({
      operationId: "listLanguages",
      tag: "Languages",
      summary: "List languages",
      description: "Lists the project's languages, base language first, then by tag. No side effects.",
      access: projectKey("read"),
      errors: [404],
      responses: {
        "200": jsonResponse("The project's languages.", listOf("Language"), {
          data: [
            { tag: "en", name: "English", is_base: true, note: "", checks: {}, created_at: T1 },
            { tag: "vi", name: "Tiếng Việt", is_base: false, note: "Say bạn, never quý khách.", checks: { case_mismatch: "off" }, created_at: T2 },
          ],
        }),
      },
    }),
    post: operation({
      operationId: "createLanguage",
      tag: "Languages",
      summary: "Add a language",
      description: text(
        "Adds a language to the project. The first language of a project becomes its base language.",
        "Returns 409 when the tag already exists. Not idempotent.",
      ),
      access: projectKey("write"),
      right: "manage",
      requestBody: jsonBody("LanguageCreateRequest", { tag: "vi", name: "Tiếng Việt" }),
      errors: [400, 404, 409],
      responses: {
        "201": jsonResponse("Language added.", schemaRef("LanguageCreated"), {
          id: LANGUAGE_ID,
          tag: "vi",
          name: "Tiếng Việt",
          is_base: false,
          note: "",
        }),
      },
    }),
  },
  "/v1/projects/{slug}/languages/{tag}": {
    parameters: [slugParameter, parameterRef("LanguageTagPath")],
    patch: operation({
      operationId: "updateLanguage",
      tag: "Languages",
      summary: "Rename or describe a language, or make it the base",
      description: text(
        "Renames the language, says what a translator into it has to know (note), says how much checks matter in it",
        "(checks) and/or makes it the base language (is_base: true; the previous base language",
        "becomes a target). Send at least one field. Translations are kept. Idempotent.",
      ),
      access: projectKey("write"),
      right: "manage",
      requestBody: jsonBody("LanguageUpdateRequest", { note: "Say bạn, never quý khách.", checks: { case_mismatch: "off" } }),
      errors: [400, 404],
      responses: OK_RESPONSE,
    }),
    delete: operation({
      operationId: "deleteLanguage",
      tag: "Languages",
      summary: "Delete a language",
      description: text(
        "Deletes the language with all its translations, their history and its words in the glossary. Cannot be undone.",
        "The base language cannot be deleted (409); make another language the base first. On an instance with",
        "plans, the words of its translations no longer count for the project's owner.",
      ),
      access: projectKey("write"),
      right: "manage",
      errors: [404, 409],
      responses: OK_RESPONSE,
    }),
  },
  "/v1/projects/{slug}/glossary": {
    parameters: [slugParameter],
    get: operation({
      operationId: "getGlossary",
      tag: "Glossary",
      summary: "Get the glossary",
      description: text(
        "Returns the whole glossary, by term: the words that are translated one way everywhere, or never.",
        "Machine translation follows it. No side effects.",
      ),
      access: projectKey("read"),
      errors: [404],
      responses: { "200": jsonResponse("The glossary.", schemaRef("Glossary"), EXAMPLE_GLOSSARY) },
    }),
    patch: operation({
      operationId: "updateGlossary",
      tag: "Glossary",
      summary: "Change the glossary",
      description: text(
        "Removes entries, then adds or changes others, all in one transaction: when the request fails, nothing is",
        "written. In set, an entry with an id changes that one, also its term. Without an id it goes by its term,",
        "whatever the case of the letters: it changes the entry that is there, which keeps its spelling, or adds a new",
        "one; with new it only adds. Fields that are left out stay, and translations are merged by language. Two entries",
        "cannot have the same term (409), and unknown languages and ids return 404. Texts that are translated already do not change.",
        "Glossary words count toward no plan. Sending the same again changes nothing more, but with new it returns 409",
        "once the term is there. Members write translations into the languages of their right only. Returns the",
        "glossary as GET does; data is empty for a credential without the read scope.",
      ),
      access: projectKey("write"),
      right: "edit",
      requestBody: jsonBody("GlossaryUpdateRequest", {
        set: [
          { term: "stop", note: "where a bus halts", translations: { vi: "trạm" } },
          { term: "Night Pass", keep: true },
        ],
        remove: ["ticket office"],
      }),
      errors: [400, 404, 409],
      responses: { "200": jsonResponse("The glossary after the change.", schemaRef("Glossary"), EXAMPLE_GLOSSARY) },
    }),
  },
  "/v1/projects/{slug}/keys": {
    parameters: [slugParameter],
    get: operation({
      operationId: "listKeys",
      tag: "Keys",
      summary: "List keys",
      description: text(
        "Lists keys with cursor pagination, optionally filtered by namespace, by tag, by open comments and by part of the key name.",
        "Rows are ordered by namespace, then key name. To read texts, use",
        "GET /v1/projects/{slug}/translations. No side effects.",
      ),
      access: projectKey("read"),
      parameters: [
        parameterRef("NamespaceFilter"),
        parameterRef("KeySearch"),
        parameterRef("TagFilter"),
        parameterRef("CommentsFilter"),
        parameterRef("Limit"),
        parameterRef("Cursor"),
      ],
      errors: [400, 404],
      responses: {
        "200": jsonResponse("One page of keys.", schemaRef("KeyPage"), {
          data: [
            {
              id: KEY_ID,
              namespace: "default",
              key: "home.title",
              description: "Main heading on the home screen",
              max_length: 40,
              tags: ["release-2"],
              created_at: T1,
              comments: 0,
            },
            { id: KEY_ID_2, namespace: "default", key: "home.start", description: "", max_length: null, tags: [], created_at: T1, comments: 1 },
          ],
          next_cursor: KEY_ID_2_CURSOR,
        }),
      },
    }),
    post: operation({
      operationId: "createKey",
      tag: "Keys",
      summary: "Create a key",
      description: text(
        "Creates a key in a namespace (default: default) and fires the key.created webhook. Returns 409 when the",
        "key already exists in that namespace. Not idempotent. To create keys together with texts, use",
        "POST /v1/projects/{slug}/import.",
      ),
      access: projectKey("write"),
      right: "edit",
      requestBody: jsonBody("KeyCreateRequest", { key: "home.title", description: "Main heading on the home screen", max_length: 40, tags: ["release-2"] }),
      errors: [400, 404, 409],
      responses: {
        "201": jsonResponse("Key created.", schemaRef("KeyCreated"), {
          id: KEY_ID,
          namespace: "default",
          key: "home.title",
          description: "Main heading on the home screen",
          max_length: 40,
          tags: ["release-2"],
        }),
      },
    }),
    delete: operation({
      operationId: "deleteKeys",
      tag: "Keys",
      summary: "Delete several keys",
      description: text(
        "Deletes the named keys of one namespace with their translations in every language, in one transaction. They",
        "stay in the trash for 30 days, and for 24 hours operation takes all of it back (POST",
        "/v1/projects/{slug}/operations/{id}/undo). Names that are not keys of the namespace are",
        "passed over, so the request can be sent again; the answer lists the keys that were deleted. Fires one",
        "key.deleted webhook with all of them, or none when there was nothing to delete. To find the keys a",
        "source file no longer has, import it with dry_run and read absent_keys. To delete keys of several namespaces,",
        "or what a filter finds, use POST /v1/projects/{slug}/bulk. On an instance with plans, the",
        "words of the translations no longer count for the project's owner.",
      ),
      access: projectKey("write"),
      right: "edit",
      requestBody: jsonBody("KeysDeleteRequest", { keys: ["home.old_title", "home.unused"] }),
      errors: [400, 404],
      responses: {
        "200": jsonResponse("The keys that were deleted.", schemaRef("KeysDeleted"), {
          namespace: "default",
          deleted: ["home.old_title", "home.unused"],
          operation: OPERATION_ID,
        }),
      },
    }),
  },
  "/v1/projects/{slug}/keys/{key}": {
    parameters: [slugParameter, parameterRef("KeyPath")],
    patch: operation({
      operationId: "updateKey",
      tag: "Keys",
      summary: "Rename, move, describe, limit or tag a key",
      description: text(
        "Renames the key, moves it to another namespace, replaces its description, the most characters of its texts and/or its tags. The namespace query",
        "parameter selects the key to change. Translations, history and screenshots stay attached.",
        "Fires the key.updated webhook. Returns 409 when the target name already exists in the target namespace.",
      ),
      access: projectKey("write"),
      right: "edit",
      parameters: [parameterRef("NamespaceSelector")],
      requestBody: jsonBody("KeyUpdateRequest", { key: "home.heading", description: "Main heading on the home screen" }),
      errors: [400, 404, 409],
      responses: OK_RESPONSE,
    }),
    delete: operation({
      operationId: "deleteKey",
      tag: "Keys",
      summary: "Delete a key",
      description: text(
        "Deletes the key with its translations in every language, then fires the key.deleted webhook. It stays in the",
        "trash for 30 days with its history and screenshots (POST /v1/projects/{slug}/trash/restore brings it back), and",
        "for 24 hours operation takes the deletion back. On an instance with plans, the words of its translations no",
        "longer count for the project's owner.",
      ),
      access: projectKey("write"),
      right: "edit",
      parameters: [parameterRef("NamespaceSelector")],
      errors: [404],
      responses: { "200": jsonResponse("The key is in the trash.", schemaRef("KeyDeleted"), { ok: true, operation: OPERATION_ID }) },
    }),
  },
  "/v1/projects/{slug}/tags": {
    parameters: [slugParameter],
    get: operation({
      operationId: "listTags",
      tag: "Tags",
      summary: "List tags",
      description: "Lists the tags that keys of the project have, by name, with the number of keys. A tag that no key has any more is gone. No side effects.",
      access: projectKey("read"),
      errors: [404],
      responses: {
        "200": jsonResponse("The project's tags.", listOf("TagCount"), {
          data: [
            { tag: "ios", keys: 12 },
            { tag: "release-2", keys: 40 },
          ],
        }),
      },
    }),
  },
  "/v1/projects/{slug}/tags/{tag}": {
    parameters: [slugParameter, parameterRef("TagPath")],
    patch: operation({
      operationId: "renameTag",
      tag: "Tags",
      summary: "Rename a tag",
      description: text(
        "Gives the tag another name on every key that has it. When keys have the new name already, both become one tag.",
        "Returns 404 when no key has the tag. It cannot be taken back as a bulk action can.",
      ),
      access: projectKey("write"),
      right: "edit",
      requestBody: jsonBody("TagRenameRequest", { tag: "release-3" }),
      errors: [400, 404],
      responses: { "200": jsonResponse("The tag, and how many keys have it now.", schemaRef("TagCount"), { tag: "release-3", keys: 40 }) },
    }),
    delete: operation({
      operationId: "deleteTag",
      tag: "Tags",
      summary: "Take a tag off every key",
      description: text(
        "Takes the tag off every key that has it; the keys stay. Returns 404 when no key has the tag. To be able to take",
        "it back, send untag to POST /v1/projects/{slug}/bulk instead.",
      ),
      access: projectKey("write"),
      right: "edit",
      errors: [404],
      responses: { "200": jsonResponse("The tag is gone.", schemaRef("TagRemoved"), { ok: true, keys: 40 }) },
    }),
  },
  "/v1/projects/{slug}/bulk": {
    parameters: [slugParameter],
    post: operation({
      operationId: "bulkUpdate",
      tag: "Bulk actions",
      summary: "Do one action on many keys",
      description: text(
        "Approves, copies or clears texts, or tags, moves or deletes keys: those named in keys, or everything filter",
        "finds. One request goes over at most 500 keys, in one transaction, and approve, unapprove, copy and clear go over",
        `at most ${TEXTS_AT_ONCE} texts, which is keys times languages, and fix over 1000. With filter, the page gets smaller by itself; more in keys`,
        "get 400, with details.field keys and the number of keys that fit in details.max. With filter, send it again with next_cursor",
        "as cursor and with operation until next_cursor is null: all requests with the same operation are one action,",
        "which POST /v1/projects/{slug}/operations/{id}/undo takes back for 24 hours. dry_run counts everything at",
        "once and changes nothing. fix leaves a text alone that changed since it was checked, and one in which somebody",
        "ignored a finding of the same check; an approved text that it changes needs a review again. A key that a request cannot do its action on is passed over and listed in skipped.",
        "The rights: translate for copy, clear and fix, review for approve and unapprove, both in every language of",
        "languages (and edit for the base language), and edit for tag, untag, move and delete. A project API key needs",
        "read as well with filter or dry_run, since the answer tells which keys there are. Fires bulk.completed when",
        "something changed, and key.deleted for deleted keys. On an instance with plans, a copy that would take the",
        "project owner's words over the plan's limit gets 402 plan_limit, and nothing of the request is written. 409: the",
        "operation is another action, or was taken back; or other requests kept changing the same texts.",
      ),
      access: projectKey("write"),
      right: "translate",
      requestBody: jsonBodyExamples("BulkRequest", {
        approve: { summary: "Approve everything with a tag", value: { action: "approve", languages: ["vi"], filter: { tag: "release-2", state: "translated" } } },
        copy: { summary: "Copy the base texts where German is empty", value: { action: "copy", from: "en", languages: ["de"], only_missing: true, filter: {} } },
        tag: { summary: "Tag keys by name", value: { action: "tag", tags: ["release-2"], keys: [{ key: "home.title" }, { namespace: "errors", key: "e.404" }] } },
        fix: { summary: "Put right what has one right answer", value: { action: "fix", languages: ["vi"], codes: ["space_mismatch", "trailing_space_mismatch"], filter: {} } },
        remove: { summary: "Count what a deletion would take", value: { action: "delete", filter: { namespace: "old" }, dry_run: true } },
        next: { summary: "Go on", value: { action: "approve", languages: ["vi"], filter: {}, operation: OPERATION_ID, cursor: KEY_ID_2_CURSOR } },
      }),
      errors: [400, 402, 404, 409],
      responses: {
        "200": jsonResponse("What this request did.", schemaRef("BulkResult"), {
          action: "approve",
          operation: OPERATION_ID,
          matched: 42,
          changed: 40,
          changed_keys: 40,
          skipped: [],
          next_cursor: null,
          undo_until: "2026-12-20T06:20:00.000Z",
        }),
      },
    }),
  },
  "/v1/projects/{slug}/operations": {
    parameters: [slugParameter],
    get: operation({
      operationId: "listOperations",
      tag: "Bulk actions",
      summary: "List what can be taken back",
      description: text(
        "Lists the bulk actions, deletions and AI fillings of the last 24 hours, newest first, at most 50, with those",
        "that were taken back already (undone_at). mine=1 leaves out what others did. No side effects.",
      ),
      access: INSIDER,
      parameters: [
        {
          name: "mine",
          in: "query",
          required: false,
          description: "Set to 1 for only what the caller did, which are the ones that anyone may take back.",
          schema: { type: "string", enum: ["1"] },
          example: "1",
        },
      ],
      errors: [404],
      responses: {
        "200": jsonResponse("The operations.", listOf("Operation"), {
          data: [
            {
              id: OPERATION_ID,
              action: "approve",
              languages: ["vi"],
              changed: 40,
              created_at: T2,
              by: { type: "user", name: "Ana" },
              yours: true,
              undone_at: null,
            },
          ],
        }),
      },
    }),
  },
  "/v1/projects/{slug}/operations/{id}/undo": {
    parameters: [slugParameter, parameterRef("OperationId")],
    post: operation({
      operationId: "undoOperation",
      tag: "Bulk actions",
      summary: "Take an operation back",
      description: text(
        "Puts back what the operation changed, for 24 hours. A text or key that somebody changed since stays as it is",
        "and is counted in kept. Deleted keys come back with everything they had; one whose name is taken by now gets",
        "another one (renamed). One request does a part of a large operation: send it again with next_cursor as cursor",
        "until that is null. One that stopped halfway can be started again without a cursor. A cursor for an operation",
        "that is not being taken back yet gets 400.",
        "Whoever did the operation may take it back, as long as they have the right it took (see POST",
        "/v1/projects/{slug}/bulk), and so may anyone with the right to manage the project. A project API key with only",
        "the translate scope may take back what it filled with AI. 404: no such operation, or one older than 24 hours;",
        "409: it was taken back already. Fires bulk.completed with the action undo, and key.restored for keys that came",
        "back. It goes on past the daily write budget, up to twice of it, and what does not fit into one day goes on the",
        "next. On an instance with plans, the words of texts that come back count again, and no limit of the plan stops them.",
      ),
      access: projectKey("write"),
      right: "translate",
      requestBody: jsonBody("UndoRequest", {}, false),
      errors: [400, 404, 409],
      responses: { "200": jsonResponse("What went back.", schemaRef("UndoResult"), { undone: 39, kept: 1, next_cursor: null }) },
    }),
  },
  "/v1/projects/{slug}/trash": {
    parameters: [slugParameter],
    get: operation({
      operationId: "listTrash",
      tag: "Trash",
      summary: "List deleted keys",
      description: text(
        "Lists the keys that were deleted in the last 30 days, last deleted first, with cursor pagination. search finds",
        "keys by their name or by a text in any language. Their words count for nobody's plan, and exports do not have",
        "them. No side effects.",
      ),
      access: INSIDER,
      parameters: [
        {
          name: "search",
          in: "query",
          required: false,
          description: "Only keys with this in their name or in one of their texts, whatever the case of the letters.",
          schema: { type: "string", maxLength: 500 },
          example: "bus",
        },
        parameterRef("Limit"),
        parameterRef("Cursor"),
      ],
      errors: [400, 404],
      responses: {
        "200": jsonResponse("One page of the trash.", schemaRef("TrashPage"), {
          data: [
            {
              id: KEY_ID,
              namespace: "default",
              key: "home.old_title",
              description: "",
              tags: [],
              base_text: "Find a bus",
              languages: ["en", "vi"],
              deleted_at: T2,
              deletes_at: "2027-01-18T06:20:00.000Z",
              by: { type: "user", name: "Ana" },
            },
          ],
          total: 1,
          next_cursor: null,
        }),
      },
    }),
    delete: operation({
      operationId: "deleteTrash",
      tag: "Trash",
      summary: "Delete keys for good",
      description: text(
        "Deletes keys in the trash, with their texts, history and screenshots, before their 30 days are over: those in",
        "ids, or all of them. This cannot be undone. IDs that are not in the trash are passed over.",
      ),
      access: projectKey("write"),
      right: "manage",
      requestBody: jsonBodyExamples("TrashDeleteRequest", {
        some: { summary: "Some keys", value: { ids: [KEY_ID] } },
        all: { summary: "Empty the trash", value: { all: true } },
      }),
      errors: [400, 404],
      responses: { "200": jsonResponse("How many are gone.", schemaRef("TrashDeleted"), { deleted: 1 }) },
    }),
  },
  "/v1/projects/{slug}/trash/restore": {
    parameters: [slugParameter],
    post: operation({
      operationId: "restoreKeys",
      tag: "Trash",
      summary: "Bring deleted keys back",
      description: text(
        "Puts keys back into the project with their texts, history, tags and screenshots. A key whose name is taken by",
        "now comes back as name_2, name_3 and so on, and renamed_from has the name it had. For a single key, key and",
        "namespace choose the name; one that is taken gets 409. IDs that are not in the trash are listed in missing.",
        "Fires key.restored. It goes on past the daily write budget, up to twice of it. On an instance with plans, texts",
        "that would take the project owner's words over the plan's limit get 402 plan_limit, and nothing comes back.",
      ),
      access: projectKey("write"),
      right: "edit",
      requestBody: jsonBodyExamples("RestoreRequest", {
        several: { summary: "Several keys", value: { ids: [KEY_ID, KEY_ID_2] } },
        named: { summary: "One key, under another name", value: { ids: [KEY_ID], key: "home.title_before" } },
      }),
      errors: [400, 402, 404, 409],
      responses: {
        "200": jsonResponse("The keys that came back.", schemaRef("RestoreResult"), {
          restored: [
            { id: KEY_ID, namespace: "default", key: "home.old_title" },
            { id: KEY_ID_2, namespace: "default", key: "home.unused_2", renamed_from: "home.unused" },
          ],
          missing: [],
        }),
      },
    }),
  },
  "/v1/projects/{slug}/translations": {
    parameters: [slugParameter],
    get: operation({
      operationId: "listTranslations",
      tag: "Translations",
      summary: "List translations of one language",
      description: text(
        "Returns one row per key with its translation in the requested language and the base-language text as",
        "context (base_text). Keys without a translation in that language have null text, state, mt and",
        "updated_at. Filters combine: namespace, q, tag, missing=1, state and comments. checks=1 adds what the checks find in each text. Cursor paginated. No side effects.",
      ),
      access: projectKey("read"),
      parameters: [
        parameterRef("LanguageQuery"),
        parameterRef("NamespaceFilter"),
        parameterRef("KeySearch"),
        parameterRef("TagFilter"),
        parameterRef("MissingOnly"),
        parameterRef("StateFilter"),
        parameterRef("CommentsFilter"),
        parameterRef("WithIssues"),
        parameterRef("WithIgnored"),
        parameterRef("FindingsFilter"),
        parameterRef("CodesFilter"),
        parameterRef("Limit"),
        parameterRef("Cursor"),
      ],
      errors: [400, 404],
      responses: {
        "200": jsonResponse("One page of translations.", schemaRef("TranslationPage"), {
          language: "vi",
          data: [
            {
              key_id: KEY_ID,
              namespace: "default",
              key: "home.title",
              description: "Main heading on the home screen",
              max_length: 40,
              tags: ["release-2"],
              text: "Tìm xe buýt",
              state: "translated",
              mt: 1,
              updated_at: T2,
              base_text: "Find your bus",
              comments: 0,
            },
            {
              key_id: KEY_ID_2,
              namespace: "default",
              key: "home.start",
              description: "",
              max_length: null,
              tags: [],
              text: null,
              state: null,
              mt: null,
              updated_at: null,
              base_text: "Start",
              comments: 1,
            },
          ],
          next_cursor: null,
        }),
      },
    }),
    put: operation({
      operationId: "upsertTranslation",
      tag: "Translations",
      summary: "Create or update a translation",
      description: text(
        "Sets the text of one key in one language. The key must already exist (create it first, or use import).",
        "The text is validated as an ICU message. An empty text clears the translation (state untranslated).",
        "Without state, unchanged text keeps its state, so review approvals survive, and changed text becomes",
        "translated. Idempotent: changed is false when nothing changed. A change is recorded in the history and",
        "fires translation.updated. Where the project has memory_fill on and this is the base language, empty",
        "translations get what people approved for the same text before, in the background. When the project has auto_mt on and this is the base language, empty",
        "translations in the other languages are machine translated in the background (only for user PATs and",
        "API keys that also have the translate scope). That work ends about half a minute after the response:",
        "languages it did not reach stay missing, for POST /v1/projects/{slug}/translate. On an instance with plans, a text that would take the",
        "project owner's words over the plan's limit gets 402 plan_limit and is not saved; texts that keep or",
        "lower the words, such as shorter or empty ones, are always saved. Background machine translation",
        "spends the owner's AI credits and stops quietly when they or the words run out. The right has to hold for the",
        "language, and base-language texts take the right to edit. An approved text loses its approval when it changes",
        "(send state reviewed to keep it, with the right to review).",
      ),
      access: projectKey("write"),
      right: "translate",
      requestBody: jsonBody("TranslationUpsertRequest", {
        key: "home.title",
        namespace: "default",
        language: "vi",
        text: "Tìm xe buýt",
      }),
      errors: [400, 402, 404],
      responses: {
        "200": jsonResponse("Saved, or already up to date.", schemaRef("TranslationUpsertResult"), {
          ok: true,
          changed: true,
        }),
      },
    }),
  },
  "/v1/projects/{slug}/translations/batch": {
    parameters: [slugParameter],
    put: operation({
      operationId: "upsertTranslationsBatch",
      tag: "Translations",
      summary: "Create or update many translations",
      description: text(
        "Sets up to 500 translations in one request, across at most 10 combinations of language and namespace,",
        "and creates the keys that do not exist yet. Every item is checked before anything is written, so one bad",
        "item rejects the whole request: the message starts with items[i] and details.index names the item.",
        "Language tags match the project's languages ignoring case, and results use the project's spelling;",
        "unknown languages return 404. Keys, translations and history are written in one transaction: when the",
        "request fails, nothing is written. 409 means other requests kept creating the same keys meanwhile; send",
        "the request again. Idempotent: unchanged texts keep their review state and changed texts become",
        "translated. Changes are recorded in the history, and each language and namespace fires import.completed.",
        "Where the project has memory_fill on, a changed base text also fills its empty translations with what people",
        "approved for the same text before: from_memory counts them, and they fire one bulk.completed (action memory).",
        "When the project has auto_mt on and the credential may translate, changed base-language texts are",
        "machine translated in the background, up to 40 texts per request, one per empty translation:",
        "auto_mt says how many keys were queued and how many were left out. On an instance with plans, a batch",
        "that would take the project owner's words over the plan's limit gets 402 plan_limit and writes nothing;",
        "background machine translation spends the owner's AI credits and stops quietly when they run out. The right has",
        "to hold for every language in items; base-language texts and keys that do not exist yet take the right to edit.",
      ),
      access: projectKey("write"),
      right: "translate",
      requestBody: jsonBody("TranslationBatchRequest", {
        items: [
          { key: "home.title", language: "en", text: "Find your bus" },
          { key: "home.title", language: "vi", text: "Tìm xe buýt" },
          { key: "e.404", namespace: "errors", language: "vi", text: "Không tìm thấy" },
        ],
      }),
      errors: [400, 402, 404, 409],
      responses: {
        "200": jsonResponse("Counters per language and namespace.", schemaRef("TranslationBatchResult"), {
          results: [
            { language: "en", namespace: "default", total_entries: 1, created_keys: 1, inserted: 1, updated: 0, unchanged: 0 },
            { language: "vi", namespace: "default", total_entries: 1, created_keys: 0, inserted: 1, updated: 0, unchanged: 0 },
            { language: "vi", namespace: "errors", total_entries: 1, created_keys: 0, inserted: 0, updated: 1, unchanged: 0 },
          ],
          auto_mt: { queued_keys: 1, skipped_keys: 0 },
          from_memory: 0,
        }),
      },
    }),
  },
  "/v1/projects/{slug}/translations/matrix": {
    parameters: [slugParameter],
    get: operation({
      operationId: "getTranslationMatrix",
      tag: "Translations",
      summary: "List translations of several languages",
      description: text(
        "Returns one row per key with an entry per requested language (null when the key has no translation in",
        "that language) and the base-language text. Filters apply across the selected languages: missing=1 keeps",
        "keys missing in at least one of them, state keeps keys where at least one of them is in that state. With",
        "count=1 the answer also has total, the number of keys that fit, and with checks=1 each row has what the checks find.",
        "Cursor paginated. No side effects.",
      ),
      access: projectKey("read"),
      parameters: [
        {
          name: "languages",
          in: "query",
          required: true,
          description: text(
            "Comma-separated language tags, 1 to 10 after removing duplicates. Each must match a project",
            "language tag, ignoring case; the response uses the project's spelling of each tag.",
          ),
          style: "form",
          explode: false,
          schema: { ...arrayOf(schemaRef("LanguageTag")), minItems: 1, maxItems: 10 },
          example: ["en", "vi"],
        },
        parameterRef("NamespaceFilter"),
        parameterRef("KeySearch"),
        parameterRef("TextSearch"),
        parameterRef("TagFilter"),
        parameterRef("MissingOnly"),
        parameterRef("StateFilter"),
        parameterRef("CommentsFilter"),
        parameterRef("WithIssues"),
        parameterRef("WithIgnored"),
        parameterRef("FindingsFilter"),
        parameterRef("CodesFilter"),
        {
          name: "count",
          in: "query",
          required: false,
          description: "Set to 1 to get total with the page. Other values are ignored.",
          schema: { type: "string", enum: ["1"] },
        },
        parameterRef("Limit"),
        parameterRef("Cursor"),
      ],
      errors: [400, 404],
      responses: {
        "200": jsonResponse("One page of matrix rows.", schemaRef("TranslationMatrix"), {
          languages: ["en", "vi"],
          data: [
            {
              key_id: KEY_ID,
              namespace: "default",
              key: "home.title",
              description: "Main heading on the home screen",
              max_length: 40,
              tags: ["release-2"],
              base_text: "Find your bus",
              translations: {
                en: { text: "Find your bus", state: "reviewed", mt: 0, updated_at: T1 },
                vi: { text: "Tìm xe buýt", state: "translated", mt: 1, updated_at: T2 },
              },
              comments: { "": 0, en: 0, vi: 0 },
            },
            {
              key_id: KEY_ID_2,
              namespace: "default",
              key: "home.start",
              description: "",
              max_length: null,
              tags: [],
              base_text: "Start",
              translations: { en: { text: "Start", state: "translated", mt: 0, updated_at: T1 }, vi: null },
              comments: { "": 0, en: 0, vi: 1 },
            },
          ],
          next_cursor: null,
        }),
      },
    }),
  },
  "/v1/projects/{slug}/qa": {
    parameters: [slugParameter],
    get: operation({
      operationId: "listQaIssues",
      tag: "QA checks",
      summary: "Run QA checks on a language",
      description: text(
        "Checks the texts of a language and returns the keys that have findings (see QACode for the checks). A",
        "translation is compared with its base text, and a text of the base language is checked by itself. Returns at",
        "most limit keys, scanning up to 5 times limit keys that have a base text, ordered by namespace and key name. A page can therefore be",
        "short or empty while next_cursor says that more keys are left to check. A check that is off finds nothing.",
        "A project without a base language returns 409. No side effects.",
      ),
      access: projectKey("read"),
      parameters: [
        parameterRef("LanguageQuery"),
        parameterRef("NamespaceFilter"),
        parameterRef("TagFilter"),
        parameterRef("CommentsFilter"),
        {
          name: "missing",
          in: "query",
          required: false,
          description: "Set to 0 to leave out keys whose translation is empty or absent. Other values are ignored.",
          schema: { type: "string", enum: ["0"] },
        },
        {
          name: "ids",
          in: "query",
          required: false,
          description: "Comma-separated key ids, 1 to 200, as a list of translations has them in key_id: only these keys are checked. Ids that the project does not have are ignored.",
          style: "form",
          explode: false,
          schema: { ...arrayOf({ type: "string" }), minItems: 1, maxItems: 200 },
        },
        parameterRef("WithIgnored"),
        parameterRef("Limit"),
        parameterRef("Cursor"),
      ],
      errors: [400, 404, 409],
      responses: {
        "200": jsonResponse("Keys with QA issues.", schemaRef("QAReport"), {
          language: "vi",
          data: [
            {
              key: "trip.eta",
              namespace: "default",
              tags: [],
              language: "vi",
              issues: [{ code: "missing_placeholder", severity: "error", detail: "{minutes} is missing", ignored: false }],
            },
            {
              key: "home.title",
              namespace: "default",
              tags: ["release-2"],
              language: "vi",
              issues: [{ code: "space_mismatch", severity: "warning", detail: "There are 2 spaces in a row", at: [3, 5], fix: "Tìm xe buýt", ignored: false }],
            },
          ],
          next_cursor: null,
        }),
      },
    }),
  },
  "/v1/projects/{slug}/qa/ignored": {
    parameters: [slugParameter],
    put: operation({
      operationId: "ignoreQaIssue",
      tag: "QA checks",
      summary: "Ignore a finding, or bring it back",
      description: text(
        "Puts one finding out of sight for everybody in the project, or brings it back (ignored: false). A finding is",
        "known by the key, the language, the code and the first 500 characters of detail, so it stays ignored when the",
        "text changes and the check says the same thing again. Returns 404 when the checks do not find it now. While a",
        "finding is ignored, the others of the same code in that text offer no fix, as it would put that one right too.",
        "The right has to hold for the language; in the base language it takes the right to edit. Idempotent.",
      ),
      access: projectKey("write"),
      right: "translate",
      requestBody: jsonBody("QAIgnoreRequest", { key: "trip.eta", language: "vi", code: "missing_placeholder", detail: "{minutes} is missing", ignored: true }),
      errors: [400, 404, 409],
      responses: {
        "200": jsonResponse("What is ignored now, or no longer.", schemaRef("QAIgnored"), {
          ok: true,
          namespace: "default",
          key: "trip.eta",
          language: "vi",
          code: "missing_placeholder",
          detail: "{minutes} is missing",
          ignored: true,
        }),
      },
    }),
  },
  "/v1/projects/{slug}/qa/read": {
    parameters: [slugParameter],
    post: operation({
      operationId: "readWithAi",
      tag: "QA checks",
      summary: "Have AI read texts for spelling and grammar",
      description: text(
        "Workers AI reads the texts of a language that it has not read as they are now, at most 20 texts and 20,000",
        "characters a request, and what it finds is among the findings of the checks (spelling, grammar) until the text",
        "changes. Send it again with next_cursor as cursor until that is null. After 30 seconds a request answers with",
        "what was read by then, and failed_keys names the texts that were not. It misses mistakes and can be wrong.",
        "dry_run: true reads nothing and says how many texts are unread and how many credits they cost.",
        "The texts count against the same daily limits as machine translation (mt_quota). On an instance with plans,",
        "each text costs the project owner's AI credits, one per word of it: 402 plan_limit when they cover none. A text",
        "without an answer, or that somebody changed meanwhile, costs nothing. 502 when nothing could be read. The",
        "right has to hold for the language; for the base language it takes the right to edit.",
      ),
      access: projectKey("read", "translate"),
      right: "translate",
      requestBody: jsonBodyExamples("QAReadRequest", {
        cost: { summary: "What it costs to read the rest", value: { language: "vi", dry_run: true } },
        read: { summary: "Read the first 20 texts", value: { language: "vi" } },
        again: { summary: "Try one again", value: { language: "vi", keys: [{ namespace: "default", key: "home.start" }] } },
      }),
      errors: [400, 402, 404, 409],
      extraResponses: {
        "502": responseRef("MachineTranslationFailed"),
        "503": responseRef("MachineTranslationUnavailable"),
      },
      responses: {
        "200": {
          description: "What was read and what AI and the other checks find in it, or with dry_run what is left to read.",
          content: {
            "application/json": {
              schema: { oneOf: [schemaRef("QAReadResult"), schemaRef("QAReadCost")] },
              examples: {
                read: {
                  summary: "Two texts were read",
                  value: {
                    language: "de",
                    read: 2,
                    failed_keys: [],
                    data: [
                      {
                        key: "home.street",
                        namespace: "default",
                        tags: [],
                        language: "de",
                        issues: [{ code: "spelling", severity: "warning", detail: '"Strase" should be "Straße": a rule', at: [4, 10], fix: "Die Straße ist lang", ignored: false }],
                      },
                    ],
                    next_cursor: null,
                    mt_quota: EXAMPLE_TRANSLATE_RESULT.mt_quota,
                    credits_spent: 6,
                    credits: EXAMPLE_TRANSLATE_RESULT.credits,
                  },
                },
                cost: { summary: "A dry run", value: { language: "vi", dry_run: true, texts: 120, credits: 430 } },
              },
            },
          },
        },
      },
    }),
  },
  "/v1/projects/{slug}/memory": {
    parameters: [slugParameter],
    get: operation({
      operationId: "searchMemory",
      tag: "Translation memory",
      summary: "Find what was translated before for a text like this",
      description: text(
        "Returns at most 5 translations of the same text or of ones that are at least half alike, best first: texts that",
        "people approved or wrote, in this project, in the owner's other projects that share their texts and that the",
        "caller can open, and in TMX files of the owner. Texts of AI that nobody approved are not among them. A project",
        "API key sees its own project and the files. Send either key, whose base text is looked up, or text. The base",
        "language returns 400. No side effects. It counts as five reads toward the rate limit.",
      ),
      access: INSIDER,
      parameters: [
        { ...(parameters.LanguageQuery as JsonObject), description: "The language of the translations to look for." },
        { name: "key", in: "query", required: false, description: "A key of the project.", schema: schemaRef("KeyName"), example: "home.title" },
        parameterRef("NamespaceSelector"),
        { name: "text", in: "query", required: false, description: "A text of the base language, in place of a key.", schema: { type: "string", minLength: 1 } },
      ],
      errors: [400, 404, 409],
      responses: {
        "200": jsonResponse("What the memory has, best first.", listOf("MemoryMatch"), {
          data: [
            {
              source: "Find a bus",
              text: "Tìm xe buýt",
              score: 0.64,
              state: "reviewed",
              updated_at: T2,
              from: { type: "string", project: "demo-app", name: "Demo App", namespace: "default", key: "home.search" },
            },
            { source: "Find your buses", text: "Tìm xe buýt của bạn", score: 0.6, state: "reviewed", updated_at: T1, from: { type: "file", name: "old-tool.tmx" } },
          ],
        }),
      },
    }),
  },
  "/v1/projects/{slug}/translations/review": {
    parameters: [slugParameter],
    post: operation({
      operationId: "reviewTranslation",
      tag: "Translations",
      summary: "Approve or reject a translation",
      description: text(
        "approve sets the state to reviewed, reject sets it back to translated. Only the state changes, never the",
        "text. Idempotent: repeating the same action writes nothing and fires no webhook; otherwise the change is",
        "recorded in the history and fires translation.updated with a review field.",
        "Returns 409 when the translation is empty or absent. The right has to hold for the language. To approve many",
        "at once, use POST /v1/projects/{slug}/bulk.",
      ),
      access: projectKey("write"),
      right: "review",
      requestBody: jsonBody("ReviewRequest", { key: "home.title", language: "vi", action: "approve" }),
      errors: [400, 404, 409],
      responses: {
        "200": jsonResponse("State after the review.", schemaRef("ReviewResult"), {
          ok: true,
          key: "home.title",
          language: "vi",
          state: "reviewed",
        }),
      },
    }),
  },
  "/v1/projects/{slug}/translations/history": {
    parameters: [slugParameter],
    get: operation({
      operationId: "getTranslationHistory",
      tag: "Translations",
      summary: "Get the history of a translation",
      description: text(
        "Returns the latest 50 changes of one key in one language, newest first, with the old and new text and",
        "the kind of actor, and for a text of AI what it had read (context). Review decisions appear as entries whose old and new text are equal. No side effects.",
      ),
      access: projectKey("read"),
      parameters: [
        parameterRef("LanguageQuery"),
        {
          name: "key",
          in: "query",
          required: true,
          description: "Key name.",
          schema: schemaRef("KeyName"),
          example: "home.title",
        },
        parameterRef("NamespaceSelector"),
      ],
      errors: [400, 404],
      responses: {
        "200": jsonResponse("Changes, newest first.", listOf("HistoryEntry"), {
          data: [
            { old_text: "Tìm xe buýt", new_text: "Tìm xe buýt", actor_type: "oauth_app", actor_name: "Claude", user: null, context: null, created_at: T3 },
            {
              old_text: null,
              new_text: "Tìm xe buýt",
              actor_type: "machine",
              actor_name: null,
              user: null,
              context: { model: MODEL, pictures: 1, near: ["home.start"], earlier: false, memory: 2, note: true, about: true, description: true, terms: 1 },
              created_at: T2,
            },
          ],
        }),
      },
    }),
  },
  "/v1/projects/{slug}/import": {
    parameters: [slugParameter],
    post: operation({
      operationId: "importTranslations",
      tag: "Import and export",
      summary: "Import a translation file",
      description: text(
        "Upserts the entries of a file into one language and namespace, creating missing keys. Every key is checked",
        "before anything is written. A text that is no ICU message rejects the whole file in json, flat-json, csv, po",
        "and xliff; in the other formats left_out names it and the rest goes in. One request writes at most 2000",
        "distinct keys. A file with more goes in with offset, 500 at a time, and that is kinder to everybody else for",
        "any file of more than 500. When a key appears twice, the last entry",
        "wins. Keys, translations and history of a request are written in one transaction: when the request fails,",
        "nothing is written. 409 means other requests kept creating the same keys meanwhile;",
        "send the request again. Idempotent: the counters report what changed, unchanged texts keep their review",
        "state and changed texts become translated. Fires import.completed. Does not trigger auto-MT. On an",
        "instance with plans, an import that would take the project owner's words over the plan's limit gets",
        "402 plan_limit and writes nothing. To bring a repository's files in without overwriting what",
        "translators changed, send only_missing; to see what an import would do, send dry_run. An instance older",
        "than 0.3.0 ignores only_missing, create_keys and dry_run and imports as if they were not sent, and one older",
        "than 0.10.0 does not know file_name, offset and the formats that came with it: check",
        "GET /v1/health first when that matters. A description goes to a key that has none, and a length limit of an",
        "xliff file takes the place of the one the key has, both for whoever may edit the project. The right has to",
        "hold for the language; a file of",
        "the base language, and one with keys that do not exist yet, take the right to edit (create_keys false passes",
        "those over instead).",
      ),
      access: projectKey("write"),
      right: "translate",
      requestBody: jsonBodyExamples("ImportRequest", {
        json: {
          summary: "Nested JSON",
          value: { language: "en", format: "json", data: { home: { title: "Find your bus", start: "Start" } } },
        },
        flatJson: {
          summary: "Flat JSON into a namespace",
          value: { language: "vi", format: "flat-json", namespace: "errors", data: { "e.404": "Không tìm thấy" } },
        },
        csv: {
          summary: "CSV",
          value: {
            language: "en",
            format: "csv",
            data: 'key,text\nhome.title,Find your bus\ntrip.eta,"Arrives in {minutes} min, maybe"\n',
          },
        },
        po: {
          summary: "PO",
          value: { language: "vi", format: "po", data: 'msgid "home.title"\nmsgstr "Tìm xe buýt"\n' },
        },
        android: {
          summary: "Android strings.xml",
          value: { language: "vi", format: "android-xml", data: ANDROID_FILE("Bắt đầu") },
        },
        fileName: {
          summary: "A file by its name",
          value: { language: "vi", file_name: "config/locales/vi.yml", data: "vi:\n  home:\n    start: Bắt đầu\n" },
        },
        fileLanguages: {
          summary: "Which languages a file has",
          value: { format: "csv", dry_run: true, data: "key,en,vi\nhome.start,Start,Bắt đầu\n" },
        },
        part: {
          summary: "The second part of a large file",
          value: { language: "en", format: "yaml", offset: 500, data: "home:\n  start: Start\n" },
        },
        onlyMissing: {
          summary: "Fill only what is missing",
          value: { language: "vi", format: "json", only_missing: true, data: { home: { start: "Bắt đầu" } } },
        },
        xliff: {
          summary: "XLIFF 1.2",
          value: {
            language: "vi",
            format: "xliff",
            data: [
              '<?xml version="1.0" encoding="UTF-8"?>',
              '<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">',
              '  <file source-language="en" target-language="vi" datatype="plaintext" original="locodeck">',
              "    <body>",
              '      <trans-unit id="home.title"><source>Find your bus</source><target>Tìm xe buýt</target></trans-unit>',
              "    </body>",
              "  </file>",
              "</xliff>",
              "",
            ].join("\n"),
          },
        },
      }),
      errors: [400, 402, 404, 409, 413],
      extraResponses: { "503": responseRef("Overloaded") },
      responses: {
        "200": jsonResponse(
          "Import counters, or what a dry run without language tells about the file.",
          { anyOf: [schemaRef("ImportResult"), schemaRef("FileContents")] },
          { ...EXAMPLE_IMPORT_RESULT, format: "json" },
        ),
      },
    }),
  },
  "/v1/projects/{slug}/export": {
    parameters: [slugParameter],
    get: operation({
      operationId: "exportTranslations",
      tag: "Import and export",
      summary: "Export translations as a file",
      description: text(
        "Writes the non-empty translations of one language into a new file, sorted by key; tag, state and comments pick some of them.",
        "A csv, xlsx or xcstrings file can hold several languages, or all of them when none is named. Without",
        "namespace, all namespaces are merged and of keys with the same name the one in default counts (xliff prefixes",
        "their unit ids with the namespace instead, and xlsx and a csv file of several languages have a column for it),",
        "so export one namespace at a time when names repeat. download=1 adds a Content-Disposition attachment",
        "header. No side effects. To change only what differs in a file you have, send that file with POST.",
      ),
      access: projectKey("read"),
      parameters: [
        {
          name: "language",
          in: "query",
          required: false,
          description: text(
            "Language tag; the language must exist in the project. For csv, xlsx and xcstrings also several, with commas",
            "between or as the parameter again, and every language when it is left out. The other formats require one.",
          ),
          schema: { type: "string" },
          example: "vi",
        },
        {
          name: "format",
          in: "query",
          required: false,
          description: "File format.",
          schema: { $ref: "#/components/schemas/FileFormat", default: "json" },
        },
        parameterRef("NamespaceFilter"),
        parameterRef("TagFilter"),
        {
          name: "state",
          in: "query",
          required: false,
          description: "Only texts in this state, or in one of several with commas between: reviewed exports what was approved.",
          schema: { type: "string" },
          example: "reviewed",
        },
        parameterRef("CommentsFilter"),
        {
          name: "download",
          in: "query",
          required: false,
          description: text(
            "Set to 1 to get a Content-Disposition attachment header with the file name",
            "<slug>[-<language>][-<namespace>] and the extension of the format. Other values are ignored.",
          ),
          schema: { type: "string", enum: ["1"] },
        },
      ],
      errors: [400, 404],
      responses: {
        "200": {
          description: "The exported file.",
          headers: {
            "Content-Disposition": {
              description: 'Only with download=1, for example attachment; filename="demo-app-vi.json".',
              schema: { type: "string" },
            },
          },
          content: {
            "application/json": {
              schema: {
                type: "object",
                description: "json: nested object split on dots. flat-json: flat object of key to text. i18next, arb and xcstrings: the file.",
              },
              examples: {
                json: { summary: "format=json", value: { home: { start: "Bắt đầu", title: "Tìm xe buýt" } } },
                flatJson: { summary: "format=flat-json", value: { "home.start": "Bắt đầu", "home.title": "Tìm xe buýt" } },
              },
            },
            "text/csv": {
              schema: { type: "string" },
              example: "key,text\nhome.start,Bắt đầu\nhome.title,Tìm xe buýt\n",
            },
            "text/plain": {
              schema: { type: "string", description: "PO catalog (format=po), .strings file (format=ios-strings) or .properties file (format=properties)." },
              example: [
                'msgid ""',
                'msgstr ""',
                '"Content-Type: text/plain; charset=UTF-8\\n"',
                '"Language: vi\\n"',
                "",
                'msgid "home.start"',
                'msgstr "Bắt đầu"',
                "",
              ].join("\n"),
            },
            "application/yaml": {
              schema: { type: "string", description: "format=yaml, flat-yaml and rails-yaml." },
              example: "vi:\n  home:\n    start: Bắt đầu\n",
            },
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
              schema: { type: "string", format: "binary", description: "The workbook as it is (format=xlsx)." },
            },
            "application/xml": {
              schema: { type: "string", description: "strings.xml (format=android-xml and compose-xml), .resx or .stringsdict file." },
              example: '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="start">Bắt đầu</string>\n</resources>\n',
            },
            "application/xliff+xml": {
              schema: { type: "string", description: "format=xliff and apple-xliff." },
              example: [
                '<?xml version="1.0" encoding="UTF-8"?>',
                '<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">',
                '  <file source-language="en" target-language="vi" datatype="plaintext" original="locodeck">',
                "    <body>",
                '    <trans-unit id="home.start">',
                "      <source>Start</source>",
                "      <target>Bắt đầu</target>",
                "    </trans-unit>",
                "    </body>",
                "  </file>",
                "</xliff>",
                "",
              ].join("\n"),
            },
          },
        },
      },
    }),
    post: operation({
      operationId: "exportIntoFile",
      tag: "Import and export",
      summary: "Export translations into the file that is there, or as JSON",
      description: text(
        "Exports as GET does, with the file in data of a JSON answer, and picks strings by name too (keys). With the",
        "file that is there in data, in any format, it writes the project's texts into that file. Only the texts that",
        "differ change in it. Comments, order, spacing and everything that is no translation stay as they are, and",
        "strings the file does not have yet are added. A translation is taken out of the file when the project has",
        "its key without a text in that language, or when source, the file of the base language, does not have the",
        "key either. One that the project could not take stays. The file of the base language keeps its strings",
        "until their keys are deleted in the project. A name that a key had in the last 30 days, and none has now,",
        "leaves every file: the key was deleted, renamed or moved. Only the base language's file of a phone app",
        "keeps it, as an app is not built without it. left_out names the texts the file has no place for, with the",
        "reason. xlsx comes and goes as base64. No side effects: it costs 1 unit like a read and does not count",
        "against the daily write budget. An instance older than 0.10.0 takes data for the formats of phone apps alone.",
      ),
      access: projectKey("read"),
      requestBody: jsonBodyExamples("ExportRequest", {
        android: {
          summary: "Android strings.xml",
          value: { language: "vi", format: "android-xml", data: ANDROID_FILE("Bat dau") },
        },
        chosen: {
          summary: "The approved texts of some keys",
          value: { language: "vi", format: "json", state: "reviewed", keys: [{ key: "home.title" }, { key: "home.start" }] },
        },
        catalog: {
          summary: "A new Xcode string catalog with every language",
          value: { format: "xcstrings" },
        },
        table: {
          summary: "One CSV file with two languages",
          value: { format: "csv", language: ["en", "vi"] },
        },
      }),
      errors: [400, 404, 413],
      responses: {
        "200": jsonResponse("The file, with the project's texts in it.", schemaRef("ExportResult"), {
          format: "android-xml",
          language: "vi",
          namespace: null,
          encoding: "text",
          data: ANDROID_FILE("Bắt đầu"),
          total_entries: 1,
          left_out: [{ key: "home.title", language: "vi", reason: "has no text in en, which Android needs" }],
        }),
      },
    }),
  },
  "/v1/projects/{slug}/stats": {
    parameters: [slugParameter],
    get: operation({
      operationId: "getProjectStats",
      tag: "Projects",
      summary: "Get translation progress",
      description: text(
        "Returns, per language, how many keys have non-empty text, how many of those are reviewed or machine",
        "translated, and the completion percent. No side effects.",
      ),
      access: projectKey("read"),
      parameters: [parameterRef("NamespaceFilter")],
      errors: [404],
      responses: {
        "200": jsonResponse("Progress per language.", schemaRef("Stats"), {
          project: "demo-app",
          total_keys: 2,
          languages: [
            {
              tag: "en",
              name: "English",
              is_base: true,
              total_keys: 2,
              translated: 2,
              reviewed: 1,
              machine: 0,
              percent: 100,
            },
            {
              tag: "vi",
              name: "Tiếng Việt",
              is_base: false,
              total_keys: 2,
              translated: 1,
              reviewed: 0,
              machine: 1,
              percent: 50,
            },
          ],
        }),
      },
    }),
  },
  "/v1/projects/{slug}/translate": {
    parameters: [slugParameter],
    post: operation({
      operationId: "machineTranslate",
      tag: "Machine translation",
      summary: "Machine translate missing translations",
      description: text(
        `Fills translations of the target language from the base language with Workers AI (${MODEL}).`,
        "Where the instance has an AI Gateway for it, a frontier model of Anthropic, OpenAI or Google looks at each of",
        "them after that, as long as there is time and not too much of the daily limit is used. The history of a",
        "translation names the model that had the last word.",
        "Where the project has memory_fill on, an empty translation first gets what people approved for the same base",
        "text before, without credits (from_memory), and AI writes the others.",
        "The model reads each key's description, the screenshots of the key, the texts near it, what the memory has for",
        "texts like it, the note of the language, what the project says about its app (about) and the glossary, and it",
        "follows the glossary. Without keys it takes up to limit keys of the namespace whose target text is",
        "missing and whose base text is not; call it again, with the keys that failed in skip_keys, until",
        "nothing is translated, nothing fails and remaining_missing stays as it was. With keys it translates those",
        "keys (when they have base text) and overwrites their existing text, unless only_missing is true. For 24 hours",
        "POST /v1/projects/{slug}/operations/{id}/undo takes back what it wrote; calls with the same operation are taken",
        "back together. Results are stored with state",
        "translated and mt = 1, recorded in the history and announced with translate.completed when at least one",
        "text was written.",
        "A text is stored only when an app could show it: with the placeholders and tags of the base text, every plural",
        "form its language needs, and the glossary's untranslated terms. The other keys are listed in failed_keys and",
        "nothing is stored for them. Returns 400 when the target is the base",
        "language and 409 when the project has no base language.",
        "The source text sent to the model counts against two daily limits, one for the account that owns the project",
        "and one for the whole instance (mt_quota in the result is the one with less left): a call translates the keys",
        "that still fit and lists the others in deferred_keys, and once nothing fits it returns 429 quota_exceeded until",
        "00:00 UTC. With either limit set to 0, machine translation is off and calls return 503.",
        "On an instance with plans, each string costs the project owner's AI credits, one per word of its base",
        "text, taken before the model is called: a call translates the strings that fit the credits left and",
        "lists the others in deferred_keys, and when none fits it returns 402 plan_limit without calling the",
        "model. Credits of strings that failed are given back, and all of them when the",
        "output would take the owner's words over the plan's limit (402 plan_limit, nothing stored). credits in",
        "the result is the balance after the call (null without plans). Where only the memory filled something and AI",
        "cannot work, the call still answers 200, and the next one says why AI does not.",
      ),
      access: projectKey("translate"),
      right: "translate",
      requestBody: jsonBody("TranslateRequest", { language: "vi", namespace: "default", limit: 50 }),
      errors: [400, 402, 404, 409],
      extraResponses: {
        "502": responseRef("MachineTranslationFailed"),
        "503": responseRef("MachineTranslationUnavailable"),
      },
      responses: {
        "200": jsonResponse("Translation counters.", schemaRef("TranslateResult"), EXAMPLE_TRANSLATE_RESULT),
      },
    }),
  },
  "/v1/projects/{slug}/keys/{key}/screenshots": {
    parameters: [slugParameter, parameterRef("KeyPath")],
    post: operation({
      operationId: "uploadScreenshot",
      tag: "Screenshots",
      summary: "Upload a screenshot for a key",
      description: text(
        "Stores an image as context for translators of this key. Send the raw bytes as the request body with the",
        "matching Content-Type (PNG, JPEG, WebP or GIF, at most 5 MB); multipart is not supported.",
        "Not idempotent: every call stores another screenshot.",
      ),
      access: projectKey("write"),
      right: "edit",
      parameters: [
        parameterRef("NamespaceSelector"),
        {
          name: "filename",
          in: "query",
          required: false,
          description: "File name stored with the image. Defaults to screenshot.<png|jpg|webp|gif>.",
          schema: { type: "string" },
          example: "home.png",
        },
      ],
      requestBody: {
        required: true,
        description: `Raw image bytes, at most 5 MB (${MAX_SCREENSHOT_BYTES} bytes). The Content-Type header selects the type.`,
        content: Object.fromEntries(SCREENSHOT_TYPES.map((type) => [type, { schema: BINARY }])),
      },
      errors: [400, 404],
      extraResponses: { "503": responseRef("StorageUnavailable") },
      responses: {
        "201": jsonResponse("Screenshot stored.", schemaRef("ScreenshotCreated"), {
          id: SCREENSHOT_ID,
          key: "home.title",
          namespace: "default",
          filename: "home.png",
          content_type: "image/png",
          size: 48213,
          seen: null,
        }),
      },
    }),
    get: operation({
      operationId: "listScreenshots",
      tag: "Screenshots",
      summary: "List the screenshots of a key",
      description: text(
        "Lists screenshot metadata for the key, oldest first. Download an image with",
        "GET /v1/projects/{slug}/screenshots/{id}. No side effects.",
      ),
      access: projectKey("read"),
      parameters: [parameterRef("NamespaceSelector")],
      errors: [404],
      responses: {
        "200": jsonResponse("Screenshot metadata.", listOf("Screenshot"), {
          data: [{ id: SCREENSHOT_ID, filename: "home.png", content_type: "image/png", size: 48213, seen: "The heading above a map, in large letters.", created_at: T1 }],
        }),
      },
    }),
  },
  "/v1/projects/{slug}/screenshots/{id}": {
    parameters: [slugParameter, parameterRef("ScreenshotId")],
    get: operation({
      operationId: "downloadScreenshot",
      tag: "Screenshots",
      summary: "Download a screenshot",
      description: "Returns the stored image bytes with their original content type. No side effects.",
      access: projectKey("read"),
      errors: [404],
      extraResponses: { "503": responseRef("StorageUnavailable") },
      responses: {
        "200": {
          description: "The image.",
          headers: {
            "Content-Disposition": {
              description: 'inline; filename="<filename>"',
              schema: { type: "string" },
            },
            "Cache-Control": { description: "private, no-cache", schema: { type: "string" } },
          },
          content: Object.fromEntries(SCREENSHOT_TYPES.map((type) => [type, { schema: BINARY }])),
        },
      },
    }),
    delete: operation({
      operationId: "deleteScreenshot",
      tag: "Screenshots",
      summary: "Delete a screenshot",
      description: "Deletes the image and its metadata. Cannot be undone.",
      access: projectKey("write"),
      right: "edit",
      errors: [404],
      extraResponses: { "503": responseRef("StorageUnavailable") },
      responses: OK_RESPONSE,
    }),
  },
  "/v1/projects/{slug}/comments": {
    parameters: [slugParameter],
    get: operation({
      operationId: "listComments",
      tag: "Comments",
      summary: "List threads of comments",
      description: text(
        "Lists what people asked and answered, one thread after the other, newest first, for one key or the whole",
        "project. A page has at most limit threads, and fewer when they hold more than 500 comments together, so go on until",
        "next_cursor is null. No side effects.",
      ),
      access: INSIDER,
      parameters: [
        { name: "key", in: "query", required: false, description: "Only threads about this key. Without it, about every key.", schema: schemaRef("KeyName"), example: "home.start" },
        {
          name: "namespace",
          in: "query",
          required: false,
          description: "With key: its namespace, default if left out. Without: only keys of this namespace.",
          schema: { type: "string", maxLength: 200 },
          example: "default",
        },
        {
          name: "language",
          in: "query",
          required: false,
          description: "Only threads about this language. Empty (language=) for those about a key as a whole. Left out for all of them.",
          schema: { type: "string" },
          example: "vi",
        },
        { name: "state", in: "query", required: false, description: "Only threads that are open, or that were closed.", schema: { type: "string", enum: ["open", "resolved"] } },
        {
          name: "thread",
          in: "query",
          required: false,
          description: "Only the thread that has the comment with this id, whatever its key is called by now. The page is empty when it is gone or its key is in the trash.",
          schema: { type: "string" },
          example: COMMENT_ID,
        },
        LIMIT_100,
        parameterRef("Cursor"),
      ],
      errors: [400, 404],
      responses: { "200": jsonResponse("One page of threads.", schemaRef("CommentPage"), { data: [EXAMPLE_THREAD], next_cursor: null }) },
    }),
    post: operation({
      operationId: "createComment",
      tag: "Comments",
      summary: "Write a comment",
      description: text(
        "Begins a thread about a key, in one language or as a whole, or answers in one (thread), which opens it again if it was closed. People who are named in",
        "the text, and those who wrote in the thread, find it among their notifications, and get an email if they want",
        "it. Of a new thread the project's owner hears too, and whoever wrote or approved the text last. An account writes or changes at",
        `most ${COMMENTS_A_DAY} comments a day (429 quota_exceeded, metric comments); a project API key counts for the`,
        `owner. 409: the thread has ${MAX_ANSWERS} answers. Fires comment.created. Not idempotent.`,
      ),
      access: projectKey("read", "write"),
      right: "view",
      requestBody: jsonBodyExamples("CommentRequest", {
        thread: { summary: "Ask about a text", value: { key: "home.start", language: "vi", text: "@Ana, is this a verb?" } },
        answer: { summary: "Answer", value: { thread: COMMENT_ID, text: "Yes, it is on a button." } },
        whole: { summary: "Say something about a key as a whole, to one of two people called Sam", value: { key: "home.start", text: "@Sam, where is this?", mentions: [MEMBER_ID] } },
      }),
      errors: [400, 404, 409],
      responses: { "201": jsonResponse("Written.", schemaRef("CommentWritten"), { id: COMMENT_ID_2, thread: EXAMPLE_THREAD, not_found: [] }) },
    }),
  },
  "/v1/projects/{slug}/comments/{id}": {
    parameters: [slugParameter, parameterRef("CommentId")],
    patch: operation({
      operationId: "updateComment",
      tag: "Comments",
      summary: "Change a comment, or close its thread",
      description: text(
        "With text: changes a comment, which only the one who wrote it can do. Whoever is named in it for the first time is",
        "told. With resolved: closes the thread, or opens it again, by the id of its first comment; with that of an answer it",
        "is 400, with the right id in details.thread. For the one who began the thread and for who may write the texts",
        "it is about: translate in its language, or edit where it is about the base language or the key as a whole. Closing",
        "fires comment.resolved. Idempotent.",
      ),
      access: projectKey("read", "write"),
      right: "view",
      requestBody: jsonBodyExamples("CommentUpdateRequest", {
        close: { summary: "Close the thread", value: { resolved: true } },
        change: { summary: "Change the text", value: { text: "@Ana, is this a verb or a noun?" } },
      }),
      errors: [400, 404],
      responses: {
        "200": jsonResponse("Changed, or already so.", schemaRef("CommentUpdated"), {
          id: COMMENT_ID,
          thread: { ...EXAMPLE_THREAD, resolved_at: T3, resolved_by: { type: "user", name: "Ana" } },
        }),
      },
    }),
    delete: operation({
      operationId: "deleteComment",
      tag: "Comments",
      summary: "Delete a comment",
      description: text(
        "Deletes a comment of one's own, or anybody's with the right to manage the project. The first of a thread with answers",
        "stays without its text, and goes with the last answer. Cannot be undone.",
      ),
      access: projectKey("read", "write"),
      right: "view",
      errors: [404],
      responses: { "200": jsonResponse("Deleted.", schemaRef("CommentDeleted"), { ok: true, thread: null }) },
    }),
  },
  "/v1/projects/{slug}/deliveries": {
    parameters: [slugParameter],
    get: operation({
      operationId: "listDeliveries",
      tag: "Deliveries",
      summary: "List deliveries",
      description: "Lists the deliveries of the project, oldest first, each with its address and what it has. Not paginated. No side effects.",
      access: projectKey("read", "write"),
      right: "view",
      errors: [404],
      responses: { "200": jsonResponse("The project's deliveries.", listOf("Delivery"), { data: [EXAMPLE_DELIVERY] }) },
    }),
    post: operation({
      operationId: "createDelivery",
      tag: "Deliveries",
      summary: "Make a delivery",
      description: text(
        "Puts strings of the project at an address of their own and publishes the first version before it answers. Whoever has",
        `the address can read them. A project has at most ${DELIVERIES_MAX} deliveries. When the first version cannot be published,`,
        "no delivery is made. Fires delivery.published. Not idempotent.",
      ),
      access: projectKey("read", "write"),
      right: "manage",
      requestBody: jsonBodyExamples("DeliveryCreateRequest", {
        all: { summary: "Every text of the project as JSON", value: { name: "Website" } },
        some: { summary: "Approved texts of two languages for an Android app", value: { name: "Android", format: "android-xml", languages: ["vi", "ja"], tag: "android", state: "reviewed" } },
      }),
      errors: [400, 404, 409],
      extraResponses: { "503": responseRef("StorageUnavailable") },
      responses: { "201": jsonResponse("Made and published.", schemaRef("Delivery"), { ...EXAMPLE_DELIVERY, version: 1, live_version: 1 }) },
    }),
  },
  "/v1/projects/{slug}/deliveries/{id}": {
    parameters: [slugParameter, parameterRef("DeliveryId")],
    patch: operation({
      operationId: "updateDelivery",
      tag: "Deliveries",
      summary: "Change a delivery, or give it another address",
      description: text(
        "Changes what a delivery has, its format, its name or whether it is published by itself. Where it is, a new version is",
        "published before the answer; one that is held at an older version or published by hand is pending then. When the new",
        "version cannot be published, the change is kept, the files stay as they were and `error` says why: 400 too_large, or 400",
        "would_be_empty when no string would be left, which only POST .../publish publishes. With new_address the new one is in",
        "`details.url` then. Fires delivery.published when there is a new version.",
      ),
      access: projectKey("read", "write"),
      right: "manage",
      requestBody: jsonBodyExamples("DeliveryUpdateRequest", {
        languages: { summary: "Every language, and those that come later", value: { languages: null } },
        address: { summary: "Another address", value: { new_address: true } },
      }),
      errors: [400, 404, 409],
      extraResponses: { "503": responseRef("StorageUnavailable") },
      responses: { "200": jsonResponse("The delivery as it is now.", schemaRef("Delivery"), EXAMPLE_DELIVERY) },
    }),
    delete: operation({
      operationId: "deleteDelivery",
      tag: "Deliveries",
      summary: "Delete a delivery",
      description: "Deletes a delivery with all of its versions. Its address answers 404 within a minute. Cannot be undone.",
      access: projectKey("write"),
      right: "manage",
      errors: [404],
      extraResponses: { "503": responseRef("StorageUnavailable") },
      responses: OK_RESPONSE,
    }),
  },
  "/v1/projects/{slug}/deliveries/{id}/publish": {
    parameters: [slugParameter, parameterRef("DeliveryId")],
    post: operation({
      operationId: "publishDelivery",
      tag: "Deliveries",
      summary: "Publish a delivery",
      description: text(
        "Publishes what the project has now, also when an older version was brought back: from then on it is published by itself",
        "again, unless automatic is false. When no file changed there is no new version. Fires delivery.published when the address",
        "shows another version than before. No request body. Idempotent.",
      ),
      access: projectKey("read", "write"),
      right: "manage",
      errors: [400, 404, 409],
      extraResponses: { "503": responseRef("StorageUnavailable") },
      responses: { "200": jsonResponse("The delivery as it is now.", schemaRef("Delivery"), EXAMPLE_DELIVERY) },
    }),
  },
  "/v1/projects/{slug}/deliveries/{id}/versions": {
    parameters: [slugParameter, parameterRef("DeliveryId")],
    get: operation({
      operationId: "listDeliveryVersions",
      tag: "Deliveries",
      summary: "List the versions of a delivery",
      description: text(
        `Lists the versions that can be brought back, newest first: at most ${VERSIONS_KEPT}, each for ${VERSION_DAYS} days after the next one replaced it. The one at the address stays in any case.`,
        "No side effects.",
      ),
      access: projectKey("read"),
      errors: [404],
      responses: {
        "200": jsonResponse("Its versions.", listOf("DeliveryVersion"), {
          data: [
            { version: 12, live: true, created_at: T2, by: { type: "delivery", name: null }, files: 4, strings: 180, bytes: 9120, changed: ["vi.json"], changed_files: 1 },
            { version: 11, live: false, created_at: T1, by: { type: "user", name: "Ana" }, files: 4, strings: 179, bytes: 9068, changed: ["en.json", "vi.json"], changed_files: 2 },
          ],
        }),
      },
    }),
  },
  "/v1/projects/{slug}/deliveries/{id}/versions/{version}/live": {
    parameters: [
      slugParameter,
      parameterRef("DeliveryId"),
      { name: "version", in: "path", required: true, description: "Number of the version.", schema: { type: "integer", minimum: 1 }, example: 11 },
    ],
    post: operation({
      operationId: "bringBackDeliveryVersion",
      tag: "Deliveries",
      summary: "Bring back an older version",
      description: text(
        "Shows a version at the address again. When it is not the newest, the delivery is held there: changes are not published until",
        "POST .../publish. The strings of the project stay as they are. Fires delivery.published when the address shows another version than before. No request body. Idempotent.",
      ),
      access: projectKey("read", "write"),
      right: "manage",
      errors: [400, 404, 409],
      extraResponses: { "503": responseRef("StorageUnavailable") },
      responses: { "200": jsonResponse("The delivery as it is now.", schemaRef("Delivery"), { ...EXAMPLE_DELIVERY, live_version: 11, held: true, strings: 179, bytes: 9068 }) },
    }),
  },
  "/v1/projects/{slug}/sites": {
    parameters: [slugParameter],
    get: operation({
      operationId: "listSites",
      tag: "Sites",
      summary: "List the sites of a project",
      description: "Lists the sites that show the strings of the project, by their address, which can name one that is not public. An app connected through OAuth needs read only. Not paginated. No side effects.",
      access: projectKey("read", "write"),
      right: "view",
      errors: [404],
      responses: { "200": jsonResponse("The project's sites.", listOf("Site"), { data: [{ origin: "https://example.com", created_at: T1 }] }) },
    }),
    post: operation({
      operationId: "addSite",
      tag: "Sites",
      summary: "Add a site",
      description: `Puts a site on the list, at most ${SITES_MAX} for a project. One that is there already stays as it is. Idempotent.`,
      access: projectKey("write"),
      right: "manage",
      requestBody: jsonBody("SiteRequest", { origin: "https://example.com" }),
      errors: [400, 404, 409],
      responses: { "201": jsonResponse("On the list.", schemaRef("Site"), { origin: "https://example.com", created_at: T1 }) },
    }),
    delete: operation({
      operationId: "removeSite",
      tag: "Sites",
      summary: "Remove a site",
      description: "Takes a site off the list. One that is not on it is 404.",
      access: projectKey("write"),
      right: "manage",
      parameters: [{ name: "origin", in: "query", required: true, description: "The address of the site, percent-encoded.", schema: { type: "string", maxLength: 300 }, example: "https://example.com" }],
      errors: [400, 404],
      responses: OK_RESPONSE,
    }),
  },
  "/v1/edit": {
    post: operation({
      operationId: "getStringsToEdit",
      tag: "Sites",
      summary: "Find the strings that somebody picked on a site",
      description: text(
        "What a window for editing needs when somebody picks a string on a site that gets its strings from a delivery: the project",
        "behind the address, these strings with their texts, and what the caller may do with each. An address of a project that the",
        "caller cannot open gets the same 404 as one that is none. Saving goes through PUT /v1/projects/{slug}/translations. Apps",
        "connected through OAuth cannot call this operation. Counts as a read. No side effects.",
      ),
      access: USER_ONLY,
      requestBody: jsonBody("EditRequest", { origin: "https://example.com", address: `https://cdn.locodeck.app/p/${STRINGS_KEY}`, languages: ["vi"], strings: [{ key: "home.start" }] }),
      errors: [400, 403, 404],
      responses: {
        "200": jsonResponse("The strings.", schemaRef("EditStrings"), {
          project: { slug: "demo-app", name: "Demo App" },
          site: { origin: "https://example.com", listed: true },
          may_manage: false,
          delivery: { id: STRINGS_ID, name: "Website", states: ["translated", "reviewed"], automatic: true, held: false },
          strings: [
            {
              namespace: "default",
              key: "home.start",
              description: "On a button",
              max_length: 20,
              texts: [
                { language: "vi", is_base: false, text: "Bắt đầu", state: "translated", may_write: true, may_review: false, delivered: true },
                { language: "en", is_base: true, text: "Start", state: "translated", may_write: false, may_review: false, delivered: true },
              ],
            },
          ],
        }),
      },
    }),
  },
  "/v1/projects/{slug}/webhooks": {
    parameters: [slugParameter],
    get: operation({
      operationId: "listWebhooks",
      tag: "Webhooks",
      summary: "List webhooks",
      description: text(
        "Lists the project's webhooks, oldest first, with who created each and whether it is paused. Secrets",
        "are never returned. Needs both read and write, because a webhook's URL can be a credential in itself and",
        "a key that only reads may sit in a public web page. created_by goes only to personal credentials: with a",
        "project API key it is left out, and paused stays. No side effects.",
      ),
      access: projectKey("read", "write"),
      right: "manage",
      errors: [404],
      responses: {
        "200": jsonResponse("The project's webhooks.", listOf("Webhook"), {
          data: [
            {
              id: WEBHOOK_ID,
              url: "https://example.com/hooks/locodeck",
              events: ["translation.updated", "import.completed"],
              active: true,
              created_at: T1,
              created_by: null,
              paused: false,
            },
          ],
        }),
      },
    }),
    post: operation({
      operationId: "createWebhook",
      tag: "Webhooks",
      summary: "Create a webhook",
      description: text(
        "Subscribes a URL to project events. Each matching event is POSTed asynchronously as JSON",
        "(see the projectEvent webhook) with an x-locodeck-signature header: sha256= followed by the hex",
        "HMAC-SHA256 of the raw body keyed with the secret. Deliveries are not retried; the latest 50 per webhook",
        "are kept in the delivery log. The secret is returned only in this response.",
        "Needs both read and write because payloads carry translation text. Not idempotent. The webhook is",
        "recorded as created by the caller (with a project API key, by whoever created the key): one a member of",
        "the owner's team created is paused while that member has no access to the project, and nothing is",
        "delivered to it meanwhile. Webhooks the owner creates are never paused.",
      ),
      access: projectKey("read", "write"),
      right: "manage",
      requestBody: jsonBody("WebhookCreateRequest", {
        url: "https://example.com/hooks/locodeck",
        events: ["translation.updated", "import.completed"],
      }),
      errors: [400, 404],
      responses: {
        "201": jsonResponse("Webhook created.", schemaRef("WebhookCreated"), {
          id: WEBHOOK_ID,
          url: "https://example.com/hooks/locodeck",
          events: ["translation.updated", "import.completed"],
          active: true,
          secret: "whsec_4f1d2c3b4a5968778695a4b3c2d1e0f9",
        }),
      },
    }),
  },
  "/v1/projects/{slug}/webhooks/{id}": {
    parameters: [slugParameter, parameterRef("WebhookId")],
    patch: operation({
      operationId: "updateWebhook",
      tag: "Webhooks",
      summary: "Update a webhook",
      description: text(
        "Changes the URL, the subscribed events and/or the active flag; every field is optional, and an omitted",
        "one keeps the value stored when the update runs. The secret cannot be changed (delete and recreate the",
        "webhook instead). Inactive webhooks receive no events. A url that, normalized as on creation, differs",
        "from the stored one makes the caller the webhook's creator (created_by), as if they had created it",
        "there; with a project API key, whoever created the key. So a webhook a member points somewhere is paused",
        "while that member has no access to the project, and the owner pointing it elsewhere makes it the owner's",
        "again. Changing only events or active leaves the creator as it is. A webhook stored before URLs were",
        "normalized may still list its URL as it was sent: sending that URL back, or any spelling of the same",
        "address, also leaves the creator as it is, and stores the URL normalized. Idempotent.",
      ),
      access: projectKey("write"),
      right: "manage",
      requestBody: jsonBody("WebhookUpdateRequest", { active: false }),
      errors: [400, 404],
      responses: OK_RESPONSE,
    }),
    delete: operation({
      operationId: "deleteWebhook",
      tag: "Webhooks",
      summary: "Delete a webhook",
      description: "Deletes the webhook and its delivery log. Cannot be undone.",
      access: projectKey("write"),
      right: "manage",
      errors: [404],
      responses: OK_RESPONSE,
    }),
  },
  "/v1/projects/{slug}/webhooks/{id}/deliveries": {
    parameters: [slugParameter, parameterRef("WebhookId")],
    get: operation({
      operationId: "listWebhookDeliveries",
      tag: "Webhooks",
      summary: "List webhook deliveries",
      description: text(
        "Returns the latest 50 delivery attempts, newest first, with the receiver's HTTP status or the network",
        "error. An unknown webhook id returns an empty list rather than 404. Needs both read and write, as listing",
        "the webhooks does. No side effects.",
      ),
      access: projectKey("read", "write"),
      right: "manage",
      errors: [404],
      responses: {
        "200": jsonResponse("Recent deliveries.", listOf("WebhookDelivery"), {
          data: [
            { id: DELIVERY_ID, event: "translation.updated", status: 200, error: null, created_at: T2 },
            {
              id: "9d3f5b7c-1e0a-4c2d-9a4b-6f8c0e2a4c37",
              event: "test",
              status: null,
              error: "Network connection lost.",
              created_at: T1,
            },
          ],
        }),
      },
    }),
  },
  "/v1/projects/{slug}/webhooks/{id}/test": {
    parameters: [slugParameter, parameterRef("WebhookId")],
    post: operation({
      operationId: "testWebhook",
      tag: "Webhooks",
      summary: "Send a test event",
      description: text(
        "Synchronously POSTs a signed test event to the webhook URL, whatever its active flag and subscribed events,",
        "records it in the delivery log and returns the outcome. No request body. 409 conflict while the webhook is",
        "paused because the member who created it has no access to the project; nothing is sent.",
      ),
      access: projectKey("write"),
      right: "manage",
      errors: [404, 409],
      responses: {
        "200": jsonResponse("Delivery outcome.", schemaRef("WebhookTestResult"), { ok: true, status: 200, error: null }),
      },
    }),
  },
  "/v1/oauth/requests/{id}": {
    parameters: [parameterRef("OAuthRequestId")],
    get: operation({
      operationId: "getOAuthRequest",
      tag: "OAuth",
      summary: "Get a pending authorization request",
      description: text(
        "Returns what a connecting app (usually an MCP client) asks for, so the consent screen can show the client,",
        "where the browser will be sent and the requested scopes. GET /oauth/authorize creates the request and",
        "sends the browser to /#/authorize/<id>. Returns 404 once the request expired or was decided, or when its",
        "client is no longer registered. No side effects. Apps connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      errors: [403, 404],
      responses: {
        "200": jsonResponse("The pending request.", schemaRef("OAuthRequest"), {
          id: OAUTH_REQUEST_ID,
          client: {
            client_id: EXAMPLE_CLIENT_ID,
            name: "Example Agent",
            uri: "https://agent.example.com",
            logo_uri: null,
            kind: "cimd",
          },
          redirect_uri: "https://agent.example.com/oauth/callback",
          redirect_host: "agent.example.com",
          scopes: ["read", "write"],
          expires_at: T2,
        }),
      },
    }),
  },
  "/v1/oauth/requests/{id}/approve": {
    parameters: [parameterRef("OAuthRequestId")],
    post: operation({
      operationId: "approveOAuthRequest",
      tag: "OAuth",
      summary: "Approve an authorization request",
      description: text(
        "Grants the client the requested scopes for the signed-in user and returns redirect_to: the client's",
        "redirect URI with an authorization code (valid for 5 minutes), the app's state when it sent one, and iss",
        "(the address the sign-in began at, RFC 9207). Navigate the browser there to finish the flow. A request can be decided",
        "once: approve and deny consume it, and later calls return 404. Approving an app the user already connected",
        "records the new scopes on the existing grant; sign-ins made earlier keep the scopes they were given. No",
        "request body. Apps connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      errors: [403, 404],
      responses: {
        "200": jsonResponse("Where to send the browser.", schemaRef("OAuthRedirect"), {
          redirect_to:
            "https://agent.example.com/oauth/callback?code=ldk_oac_0123456789abcdef0123456789abcdef0123456789abcdef" +
            "&state=af0ifjsldkj&iss=https%3A%2F%2Flocodeck.example.com",
        }),
      },
    }),
  },
  "/v1/oauth/requests/{id}/deny": {
    parameters: [parameterRef("OAuthRequestId")],
    post: operation({
      operationId: "denyOAuthRequest",
      tag: "OAuth",
      summary: "Deny an authorization request",
      description: text(
        "Rejects the request and returns redirect_to: the client's redirect URI with error=access_denied,",
        "error_description, the app's state when it sent one, and iss. Nothing is granted. The request is consumed;",
        "later calls return 404. No request body. Apps connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      errors: [403, 404],
      responses: {
        "200": jsonResponse("Where to send the browser.", schemaRef("OAuthRedirect"), {
          redirect_to:
            "https://agent.example.com/oauth/callback?error=access_denied" +
            "&error_description=The+user+declined+access&state=af0ifjsldkj&iss=https%3A%2F%2Flocodeck.example.com",
        }),
      },
    }),
  },
  "/v1/oauth/grants": {
    get: operation({
      operationId: "listOAuthGrants",
      tag: "OAuth",
      summary: "List connected apps",
      description: text(
        "Lists the apps the user connected through OAuth, most recently used first. Only grants that still hold a",
        "live token or authorization code are listed, with the scopes those carry. Not paginated. No side effects.",
        "Apps connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      errors: [403],
      responses: {
        "200": jsonResponse("The user's grants.", listOf("OAuthGrant"), {
          data: [
            {
              id: GRANT_ID,
              client_id: EXAMPLE_CLIENT_ID,
              client_name: "Example Agent",
              client_uri: "https://agent.example.com",
              scopes: ["read", "write"],
              created_at: T1,
              last_used_at: T3,
            },
          ],
        }),
      },
    }),
  },
  "/v1/oauth/grants/{id}": {
    parameters: [parameterRef("OAuthGrantId")],
    delete: operation({
      operationId: "revokeOAuthGrant",
      tag: "OAuth",
      summary: "Disconnect an app",
      description: text(
        "Revokes the grant together with every authorization code, access token and refresh token issued under",
        "it, on every installation of the app; the app must ask for consent again. Returns 404 when the grant",
        "does not belong to the user.",
        "Apps connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      errors: [403, 404],
      responses: OK_RESPONSE,
    }),
  },
  "/v1/team": {
    get: operation({
      operationId: "getTeam",
      tag: "Team",
      summary: "Get the caller's team",
      description: text(
        "Returns the team of the projects the caller owns: the seats, the people on it in seat order (whether each",
        "is suspended and which of the caller's projects they work in) and the pending invites. Each person and",
        "each pending invite holds one seat, however many projects they cover. With billing off, seats.allowed is",
        "null and teams are unlimited. No side effects.",
      ),
      access: USER_ONLY,
      errors: [403],
      responses: {
        "200": jsonResponse("The team.", schemaRef("Team"), {
          seats: { allowed: 3, used: 2, enforced: true },
          members: [
            {
              user_id: MEMBER_ID,
              name: "Binh",
              email: "binh@example.com",
              joined_at: T2,
              suspended: false,
              projects: [DEMO_GRANT],
            },
          ],
          invites: [
            {
              id: INVITE_ID,
              email: "chi@example.com",
              created_at: T3,
              url: `https://locodeck.example.com/#/invites/${INVITE_ID}?t=${INVITE_TOKEN}`,
              projects: [DEMO_GRANT],
            },
          ],
        }),
      },
    }),
  },
  "/v1/team/invites": {
    post: operation({
      operationId: "createTeamInvite",
      tag: "Team",
      summary: "Invite a person by email",
      description: text(
        "Invites the person with this email address into some of the caller's projects, and says what they may do in",
        "each: a right, and the languages it holds for. A slug alone gives the right to manage. No email is sent: share",
        "the returned url, which accepting needs; the person also sees the invite after signing in with that",
        "address, but can only decline it from there. The invite holds a",
        "seat until it is answered or canceled, so on an instance with plans it needs a free one: Free has none",
        "and gets 402 plan_limit (limit seats), as does Plus or Pro with every seat taken. 400 for a bad email, an",
        "empty projects list or a slug the caller does not own (details.field projects); 409 for the caller's own",
        "address, someone already on the team, or a pending invite to the address. Not idempotent. Apps",
        "connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      requestBody: jsonBody("TeamInviteRequest", { email: "chi@example.com", projects: [{ slug: "demo-app", permission: "translate", languages: ["vi"] }] }),
      errors: [400, 402, 403, 409],
      responses: {
        "201": jsonResponse("Invite created.", schemaRef("TeamInvite"), {
          id: INVITE_ID,
          email: "chi@example.com",
          created_at: T3,
          url: `https://locodeck.example.com/#/invites/${INVITE_ID}?t=${INVITE_TOKEN}`,
          projects: [DEMO_GRANT],
        }),
      },
    }),
  },
  "/v1/team/invites/{id}": {
    parameters: [parameterRef("InviteId")],
    patch: operation({
      operationId: "updateTeamInvite",
      tag: "Team",
      summary: "Change a pending invite's projects",
      description: text(
        "Replaces the projects a pending invite of the caller adds its person to, and what they may do there. 404 for an invite of someone",
        "else, or one already answered or canceled. Idempotent. Apps connected through OAuth cannot call this",
        "operation.",
      ),
      access: USER_ONLY,
      requestBody: jsonBody("TeamInviteUpdateRequest", {
        projects: [{ slug: "demo-app", permission: "translate", languages: ["vi"] }, { slug: "shop", permission: "review" }],
      }),
      errors: [400, 403, 404],
      responses: {
        "200": jsonResponse("The invite as it is now.", schemaRef("TeamInvite"), {
          id: INVITE_ID,
          email: "chi@example.com",
          created_at: T3,
          url: `https://locodeck.example.com/#/invites/${INVITE_ID}?t=${INVITE_TOKEN}`,
          projects: [
            DEMO_GRANT,
            { slug: "shop", name: "Shop", permission: "review", languages: null },
          ],
        }),
      },
    }),
    delete: operation({
      operationId: "cancelTeamInvite",
      tag: "Team",
      summary: "Cancel a pending invite",
      description: text(
        "Cancels a pending invite of the caller, which frees its seat; its link stops working. 404 for an invite",
        "of someone else, or one already answered or canceled. Apps connected through OAuth cannot call this",
        "operation.",
      ),
      access: USER_ONLY,
      errors: [403, 404],
      responses: OK_RESPONSE,
    }),
  },
  "/v1/team/members/{userId}": {
    parameters: [parameterRef("MemberUserId")],
    patch: operation({
      operationId: "updateTeamMember",
      tag: "Team",
      summary: "Change a person's projects, or keep them",
      description: text(
        "Changes a person on the caller's team. projects replaces the caller's projects they work in and what they may do",
        "there; a slug alone keeps the right they have in it. An empty",
        "list keeps them on the team, holding their seat. keep (true) moves them to the front of the seat order:",
        "when the plan has fewer seats than people, the people last in that order are suspended, so this person",
        "stays active and someone else is suspended instead. Send at least one field. 404 for someone not on the",
        "team. Apps connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      requestBody: jsonBodyExamples("TeamMemberUpdateRequest", {
        projects: {
          summary: "Change projects",
          value: { projects: [{ slug: "demo-app", permission: "translate", languages: ["vi"] }, { slug: "shop", permission: "review" }] },
        },
        keep: { summary: "Keep this person active", value: { keep: true } },
      }),
      errors: [400, 403, 404],
      responses: {
        "200": jsonResponse("The person as they are now.", schemaRef("TeamMember"), {
          user_id: MEMBER_ID,
          name: "Binh",
          email: "binh@example.com",
          joined_at: T2,
          suspended: false,
          projects: [
            DEMO_GRANT,
            { slug: "shop", name: "Shop", permission: "review", languages: null },
          ],
        }),
      },
    }),
    delete: operation({
      operationId: "removeTeamMember",
      tag: "Team",
      summary: "Remove a person from the team",
      description: text(
        "Takes the person off the caller's team and out of all the caller's projects at once, which frees their",
        "seat. Their work stays in the projects; the project API keys and webhooks they created stop working, and",
        "work again if they get access back. 404 for someone not",
        "on the team. Apps connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      errors: [403, 404],
      responses: OK_RESPONSE,
    }),
  },
  "/v1/notifications": {
    get: operation({
      operationId: "listNotifications",
      tag: "Notifications",
      summary: "List what is new for the caller",
      description: text(
        "Goes over all projects of the caller. The first page begins with invites and with texts that wait for them, one",
        "line for each project; then come the comments they were told of, newest first, for 90 days. Reading the list marks nothing as",
        "read. An app connected through OAuth needs the read scope. No side effects.",
      ),
      access: USER_ONLY,
      parameters: [
        { name: "unread", in: "query", required: false, description: "Set to 1 for only what the caller has not read. Other values are ignored.", schema: { type: "string", enum: ["1"] } },
        LIMIT_100,
        parameterRef("Cursor"),
      ],
      errors: [400, 403],
      responses: {
        "200": jsonResponse("One page of notifications.", schemaRef("NotificationPage"), {
          data: [
            { id: `strings:${PROJECT_ID}:translate`, kind: "strings", project: { slug: "demo-app", name: "Demo App" }, waiting: "translate", count: 12, languages: [{ language: "vi", count: 12 }], created_at: null, read_at: null },
            {
              id: COMMENT_ID,
              kind: "mention",
              project: { slug: "demo-app", name: "Demo App" },
              namespace: "default",
              key: "home.start",
              language: "vi",
              thread: COMMENT_ID,
              by: { type: "user", name: "Ben" },
              text: "@Ana, is this a verb?",
              mentions: [{ user_id: USER_ID, name: "Ana", start: 0, end: 4 }],
              created_at: T1,
              read_at: null,
            },
          ],
          unread: 2,
          next_cursor: null,
        }),
      },
    }),
  },
  "/v1/notifications/read": {
    post: operation({
      operationId: "markNotificationsRead",
      tag: "Notifications",
      summary: "Mark notifications as read",
      description: text(
        "Marks those with these ids as read, or all that GET /v1/notifications lists now. With until, what came after that time",
        "stays unread: send the created_at of the newest one that was shown, so that nobody misses what came meanwhile. No email",
        "goes out any more about a comment that was read. An answer marks what the caller was told of its thread as read by itself. An",
        "app connected through OAuth needs the scopes read and write. Idempotent.",
      ),
      access: USER_ONLY,
      requestBody: jsonBodyExamples("NotificationsReadRequest", {
        one: { summary: "One of them", value: { ids: [COMMENT_ID] } },
        all: { summary: "All of them", value: { all: true } },
        shown: { summary: "All that were shown", value: { all: true, until: T1 } },
      }),
      errors: [400, 403],
      responses: OK_RESPONSE,
    }),
  },
  "/v1/notifications/settings": {
    get: operation({
      operationId: "getNotificationSettings",
      tag: "Notifications",
      summary: "Get what the caller wants to hear of",
      description: "Returns which emails the caller gets, and which projects they hear of. An app connected through OAuth needs the read scope. No side effects.",
      access: USER_ONLY,
      errors: [403],
      responses: { "200": jsonResponse("The settings.", schemaRef("NotificationSettings"), EXAMPLE_NOTIFICATION_SETTINGS) },
    }),
    patch: operation({
      operationId: "updateNotificationSettings",
      tag: "Notifications",
      summary: "Change what the caller wants to hear of",
      description: text(
        "Turns the emails about comments, those that help somebody start and the news on or off, and the comments of a",
        "project altogether: with none, they are no notification either. Apps connected through OAuth cannot call this operation. Idempotent.",
      ),
      access: USER_ONLY,
      requestBody: jsonBody("NotificationSettingsRequest", { email: { reply: false }, projects: { "old-app": "none" } }),
      errors: [400, 403, 404],
      responses: { "200": jsonResponse("The settings as they are now.", schemaRef("NotificationSettings"), EXAMPLE_NOTIFICATION_SETTINGS) },
    }),
  },
  "/v1/notifications/unsubscribe": {
    parameters: [
      { name: "t", in: "query", required: true, description: "The secret in the link of an email. It opens nothing else.", schema: { type: "string" }, example: UNSUBSCRIBE_TOKEN },
      { name: "emails", in: "query", description: "Which emails it is about: with guide those that help somebody start, without it those about comments.", schema: { type: "string", enum: ["guide"] } },
    ],
    get: operation({
      operationId: "showUnsubscribe",
      tag: "Notifications",
      summary: "Page of the link that turns emails off",
      description: "Returns a page for the browser with a button that turns these emails off. Opening it changes nothing. No side effects.",
      access: PUBLIC,
      responses: { "200": htmlPage("The page with the button.") },
    }),
    post: operation({
      operationId: "unsubscribe",
      tag: "Notifications",
      summary: "Turn emails off without a sign-in",
      description: "Turns off all emails about comments, or all that help somebody start, for the person whom the email went to, without a sign-in. The button of the page sends it, and so do mail programs with their own (RFC 8058); the body is not read. Idempotent.",
      access: PUBLIC,
      responses: { "200": htmlPage("They are off."), "404": htmlPage("No account has this secret.") },
    }),
  },
  "/v1/invites": {
    get: operation({
      operationId: "listInvites",
      tag: "Team",
      summary: "List invites to the caller",
      description: text(
        "Lists the pending invites to the caller's email address (ignoring case), oldest first, with who sent",
        "each, the projects it adds the caller to and what they may do there. The invites carry no link: accepting one needs the link its",
        "owner sent. An app connected through OAuth needs the read scope. Not paginated. No side effects.",
      ),
      access: USER_ONLY,
      errors: [403],
      responses: {
        "200": jsonResponse("Invites to the caller.", listOf("ReceivedInvite"), {
          data: [
            {
              id: INVITE_ID,
              owner: { name: "Ana", email: "ana@example.com" },
              projects: [DEMO_GRANT],
              created_at: T3,
            },
          ],
        }),
      },
    }),
  },
  "/v1/invites/{id}/accept": {
    parameters: [parameterRef("InviteId")],
    post: operation({
      operationId: "acceptInvite",
      tag: "Team",
      summary: "Accept an invite",
      description: text(
        "Accepts an invite to the caller's email address with the secret of the invite link the owner sent",
        "(token, the t parameter of the link): the caller joins the owner's team, last in its seat order, and",
        "every project of the invite the owner still owns. 404 when no pending invite with this id is addressed",
        "to the caller; 403 forbidden when token is missing or wrong, since sign-up does not prove an address and",
        "the link is what shows the caller was invited. Otherwise it always works, since the invite held a seat;",
        "if the owner's seats shrank since, the caller's access stays paused until seats return. Apps connected",
        "through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      requestBody: jsonBody("InviteAcceptRequest", { token: INVITE_TOKEN }),
      errors: [403, 404],
      responses: {
        "200": jsonResponse("Joined.", schemaRef("InviteAccepted"), { projects: [{ slug: "demo-app", name: "Demo App" }] }),
      },
    }),
  },
  "/v1/invites/{id}/decline": {
    parameters: [parameterRef("InviteId")],
    post: operation({
      operationId: "declineInvite",
      tag: "Team",
      summary: "Decline an invite",
      description: text(
        "Declines an invite to the caller's email address, which frees the seat it held. It needs no link. 404",
        "when no pending invite with this id is addressed to the caller. No request body. Apps connected through",
        "OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      errors: [403, 404],
      responses: OK_RESPONSE,
    }),
  },
  "/v1/billing/plans": {
    get: operation({
      operationId: "getBillingPlans",
      tag: "Billing",
      summary: "List plans and prices",
      description: text(
        "Lists the plans with their limits and prices, and the AI credit packs.",
        "Prices come from the Polar products and are cached for up to 10 minutes; an entry whose price Polar",
        "could not give has price null. A plan's price is for its owner alone; seat_price is what each invited",
        "person adds on Plus and Pro. Both are by the month; yearly has the two by the year for a plan sold so",
        "too. With billing off, enabled is false, no plan has a price and there are no packs. No side effects.",
      ),
      access: PUBLIC,
      responses: {
        "200": jsonResponse("Plans and credit packs.", schemaRef("BillingCatalog"), {
          enabled: true,
          plans: [
            { id: "free", name: "Free", price: { amount: 0, currency: "usd", interval: "month" }, seat_price: null, yearly: null, words: 20000, monthly_credits: 100, api_keys_per_project: 1 },
            {
              id: "plus",
              name: "Plus",
              price: { amount: 900, currency: "usd", interval: "month" },
              seat_price: { amount: 900, currency: "usd", interval: "month" },
              yearly: { price: { amount: 7560, currency: "usd", interval: "year" }, seat_price: { amount: 7560, currency: "usd", interval: "year" } },
              words: 100000,
              monthly_credits: 1000,
              api_keys_per_project: 5,
            },
            {
              id: "pro",
              name: "Pro",
              price: { amount: 2900, currency: "usd", interval: "month" },
              seat_price: { amount: 900, currency: "usd", interval: "month" },
              yearly: { price: { amount: 24360, currency: "usd", interval: "year" }, seat_price: { amount: 7560, currency: "usd", interval: "year" } },
              words: null,
              monthly_credits: 10000,
              api_keys_per_project: null,
            },
          ],
          credit_packs: [{ id: POLAR_PRODUCT_ID, credits: 5000, price: { amount: 500, currency: "usd", interval: null } }],
        }),
      },
    }),
  },
  "/v1/billing": {
    get: operation({
      operationId: "getBilling",
      tag: "Billing",
      summary: "Get the account's plan and usage",
      description: text(
        "Returns the signed-in account's plan and how it is paid, the limits that apply, the words it stores, its",
        "AI credits this month, its Polar subscription, its seats for the people on its team, and whether the",
        "customer portal opens for it. With billing off it returns only enabled (false). No side effects, except",
        "that a month of credits that has ended renews: a calendar month of an account without a live",
        "subscription, or a month of the year a plan is paid for.",
      ),
      access: USER_ONLY,
      responses: {
        "200": jsonResponse("The account's billing state.", schemaRef("BillingAccount"), {
          enabled: true,
          plan: { id: "plus", name: "Plus", interval: "year" },
          limits: { words: 100000, monthly_credits: 1000, api_keys_per_project: 5 },
          usage: { words: 18342 },
          credits: { plan_left: 740, plan_allowance: 1000, purchased: 5000, period_start: T1, period_end: "2027-01-19T06:15:00.000Z" },
          subscription: { status: "active", plan: "plus", interval: "year", cancel_at_period_end: false, current_period_end: "2027-12-19T06:15:00.000Z" },
          seats: { allowed: 3, used: 2, purchased: 3, for_sale: true },
          portal: true,
        }),
      },
    }),
  },
  "/v1/billing/seats": {
    post: operation({
      operationId: "updateBillingSeats",
      tag: "Billing",
      summary: "Set the member seats",
      description: text(
        "Sets how many people besides the owner the account's Plus or Pro subscription pays for (0 to 1,000), each",
        "at the plan's seat_price. The Polar subscription's seat count becomes this plus one, the owner's own seat.",
        "Added seats are billed now (prorated); removed seats are credited on the next invoice, which on a plan",
        "paid by the year may be its renewal. 409 when seats are",
        "not for sale (Free, no live subscription, or one set to end; the message says which), when",
        "seats is below the seats in use (details.used: people on the team and pending invites), when expected",
        "is sent and differs from the member seats the subscription has in Polar now (details.purchased: that",
        "count; nothing is sent to Polar), when plan or interval is sent and the subscription has another plan or",
        "is paid another way now (details.plan and details.interval; nothing is sent to Polar either), when seats",
        "equals the seats bought, or when the card cannot be charged",
        "for the seats to add (nothing changes). The change starts from the",
        "subscription as Polar has it now, which is read and applied first, so seats changed in Polar's portal",
        "count before their webhook arrives; a client that asked its user to confirm the change sends expected,",
        "plan and interval, so such a change is confirmed again rather than billed for another difference or at",
        "another price. Lowering seats",
        "stores the new count before asking Polar, in a statement that counts the people holding seats, so an",
        "invite sent meanwhile is refused (402) rather than left without a seat, and a state of the subscription",
        "that Polar reports with no change newer than the one the decrease started from cannot put the previous",
        "count back. If Polar then",
        "refuses the change (HTTP 4xx), the count stored before comes back, and if its answer leaves unknown",
        "whether it applied the change (no answer in time, a network error, a 5xx), the lower count stays",
        "until Polar reports a newer state of the subscription; after 2 minutes without one, the next state",
        "Polar reports, or the hourly task's read of the subscription, settles it. The subscription Polar",
        "returns applies at once.",
        "502 when Polar cannot be reached or refuses, with details.unconfirmed when it did not say whether it",
        "added the seats. Apps connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      requestBody: jsonBody("SeatsUpdateRequest", { seats: 3, expected: 2, plan: "plus", interval: "month" }),
      errors: [400, 403],
      responses: {
        "200": jsonResponse("The seats as they are now.", schemaRef("SeatsUpdated"), { seats: { allowed: 3, used: 2, purchased: 3 } }),
      },
      extraResponses: { "404": responseRef("BillingDisabled"), "409": responseRef("SeatsConflict"), "502": responseRef("BillingUnavailable") },
    }),
  },
  "/v1/billing/checkout": {
    post: operation({
      operationId: "createCheckout",
      tag: "Billing",
      summary: "Buy a plan or a credit pack",
      description: text(
        "Opens a Polar checkout for plus or pro, paid by the month or the year (interval), or a credit pack, and",
        "returns the payment page's url, which shows the account's email; Polar sends the",
        "user back to <origin>/#/billing?checkout=<id>. The plan or credits change once Polar's webhook confirms",
        "the payment, usually within seconds, and within about an hour when that webhook is lost. With a live",
        "subscription (active, trialing or past_due), plus and pro",
        "switch it instead, and the answer is changed with effective. A switch that takes nothing away (Plus to",
        "Pro, the month to the year, or both) applies now and Polar bills the difference; any other (Pro to Plus,",
        "or the year to the month) applies at the next renewal, and replaces one that waits already. The plan and",
        "interval the account has, sent while a switch waits, call that switch off, and nothing is billed. The member",
        "seats stay. A switch is decided from the subscription as Polar has it just before (read and applied",
        "first), so a change made in Polar's portal counts before its webhook arrives: a subscription set to end or",
        "already on the plan and interval gets 409, and one that ended is bought with a checkout. When the card",
        "cannot be charged for a switch that applies now, nothing changes (409); when Polar does not say whether",
        "it made one, the answer is 502 with details.unconfirmed. A client that asked",
        "its user to confirm sends expected, and seats for a switch that applies now: when the plan would do",
        "something else by now, or bill for other seats, the answer is 409 and nothing changes. The plan and",
        "interval the account is already on, with no switch that waits, or is already switching to, a subscription",
        "set to end, and an account whose email address Polar does not take get 409. 400 for an interval the plan",
        "is not sold by, and for interval, expected or seats sent with a credit pack. Not idempotent. Apps",
        "connected through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      requestBody: jsonBodyExamples("CheckoutRequest", {
        plan: { summary: "A plan, paid as the account pays now or by the month", value: { product: "pro" } },
        yearly: { summary: "A plan paid by the year", value: { product: "pro", interval: "year" } },
        confirmed: { summary: "A switch the user confirmed to be charged now, for 2 member seats", value: { product: "plus", interval: "year", expected: "now", seats: 2 } },
        keep: { summary: "The plan the account has, to call off the switch to another", value: { product: "pro", interval: "month", expected: "keep" } },
        creditPack: { summary: "A credit pack", value: { product: POLAR_PRODUCT_ID } },
      }),
      errors: [400, 403],
      responses: {
        "200": {
          description: "A checkout to open, or a subscription switched or kept.",
          content: {
            "application/json": {
              schema: schemaRef("CheckoutResult"),
              examples: {
                checkout: { summary: "Checkout", value: { url: "https://polar.sh/checkout/polar_c_example" } },
                upgrade: { summary: "Subscription switched now", value: { changed: true, effective: "now" } },
                downgrade: { summary: "Subscription switches at its next renewal", value: { changed: true, effective: "next_period" } },
                keep: { summary: "Subscription goes on, the switch called off", value: { changed: true, effective: "keep" } },
              },
            },
          },
        },
      },
      extraResponses: { "404": responseRef("BillingDisabled"), "409": responseRef("CheckoutConflict"), "502": responseRef("BillingUnavailable") },
    }),
  },
  "/v1/billing/portal": {
    post: operation({
      operationId: "createBillingPortalSession",
      tag: "Billing",
      summary: "Open the customer portal",
      description: text(
        "Returns the address of Polar's customer portal for this account, where the user changes payment",
        "methods, downloads invoices and cancels or resumes the subscription. Returns 409 for an account with",
        "no subscription and no purchase, which GET /v1/billing reports as portal false. Apps connected",
        "through OAuth cannot call this operation.",
      ),
      access: USER_ONLY,
      errors: [403, 409],
      responses: {
        "200": jsonResponse("The portal.", schemaRef("BillingPortal"), { url: "https://polar.sh/example/portal?customer_session_token=polar_cst_example" }),
      },
      extraResponses: { "404": responseRef("BillingDisabled"), "502": responseRef("BillingUnavailable") },
    }),
  },
  "/v1/billing/webhook": {
    post: operation({
      operationId: "receivePolarWebhook",
      tag: "Billing",
      summary: "Receive a Polar webhook",
      description: text(
        "Polar reports subscriptions (subscription.created, active, updated, uncanceled, canceled, past_due,",
        "cycled, revoked and any other subscription.* event) and credit pack orders (order.paid,",
        "order.refunded) here; other events are acknowledged and ignored. The request is signed as Standard",
        "Webhooks specifies, with the endpoint's secret (POLAR_WEBHOOK_SECRET): a bad signature or a timestamp",
        "more than 5 minutes off gets 401. A subscription event is a notice: the subscription's current state is",
        "read from Polar (GET /v1/subscriptions/{id}) and applied, so events may arrive in any order and late",
        "retries change nothing; when Polar cannot be read, or does not show yet what an event of the last 10",
        "minutes reports, the delivery gets 502 and Polar retries it. A",
        "webhook-id is recorded only once its event has applied; one already recorded, an event about an",
        "unknown user, a subscription Polar does not have, and a live subscription of a product the instance",
        "does not sell change nothing and still get 200. Signed deliveries",
        "are not rate limited; requests refused before their signature passes are, per client address.",
      ),
      access: PUBLIC,
      parameters: [
        {
          name: "webhook-id",
          in: "header",
          required: true,
          description: "Unique id of the delivery; a repeated id is processed once.",
          schema: { type: "string" },
          example: "msg_2Lh7aVuE1Xc3TqkZ",
        },
        {
          name: "webhook-timestamp",
          in: "header",
          required: true,
          description: "Unix time in seconds when Polar signed the delivery.",
          schema: { type: "string", pattern: "^[0-9]+$" },
          example: "1797660900",
        },
        {
          name: "webhook-signature",
          in: "header",
          required: true,
          description: "Space-separated v1,<base64 HMAC-SHA256 of webhook-id.webhook-timestamp.body> values; one must match.",
          schema: { type: "string" },
          example: "v1,K5oZfzN95Z9UVu1EsfQmfVNQhnkZ2pj9o9NDN/H/pI4=",
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("PolarWebhookEvent"),
            example: {
              type: "subscription.active",
              timestamp: T1,
              data: {
                id: "sub_example",
                status: "active",
                product_id: POLAR_PRODUCT_ID,
                recurring_interval: "month",
                current_period_start: T1,
                current_period_end: "2027-01-19T06:15:00.000Z",
                cancel_at_period_end: false,
                customer: { external_id: USER_ID },
              },
            },
          },
        },
      },
      errors: [400],
      responses: OK_RESPONSE,
      extraResponses: {
        "401": responseRef("WebhookSignatureInvalid"),
        "404": responseRef("BillingDisabled"),
        "502": responseRef("BillingUnavailable"),
      },
    }),
  },
};

// ---------- outgoing webhook requests ----------

const webhooks: JsonObject = {
  projectEvent: {
    post: {
      operationId: "receiveProjectEvent",
      tags: ["Webhooks"],
      summary: "Project event sent to a webhook URL",
      description: text(
        "locodeck POSTs this request to every active webhook subscribed to the event, after the triggering API",
        "call has answered. Verify x-locodeck-signature by computing the hex HMAC-SHA256 of the raw request body",
        "with the webhook secret and comparing it, in constant time, with the value after sha256=.",
        "Deliveries are not retried.",
      ),
      security: [],
      parameters: [
        {
          name: "x-locodeck-event",
          in: "header",
          required: true,
          description: "Event name, same as the event field of the body.",
          schema: { type: "string" },
          example: "translation.updated",
        },
        {
          name: "x-locodeck-signature",
          in: "header",
          required: true,
          description: "sha256= followed by the hex HMAC-SHA256 of the raw body, keyed with the webhook secret.",
          schema: { type: "string", pattern: "^sha256=[0-9a-f]{64}$" },
          example: "sha256=5d41402abc4b2a76b9719d911017c5925d41402abc4b2a76b9719d911017c592",
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("WebhookPayload"),
            examples: {
              translationUpdated: {
                summary: "translation.updated",
                value: {
                  event: "translation.updated",
                  project: "demo-app",
                  data: { key: "home.title", namespace: "default", language: "vi", text: "Tìm xe buýt", state: "translated" },
                  at: T1,
                },
              },
              keyUpdated: {
                summary: "key.updated",
                value: {
                  event: "key.updated",
                  project: "demo-app",
                  data: { key: "home.heading", namespace: "default", previous_key: "home.title", previous_namespace: "default" },
                  at: T1,
                },
              },
              keyRestored: {
                summary: "key.restored",
                value: { event: "key.restored", project: "demo-app", data: { keys: [{ namespace: "default", key: "home.title" }] }, at: T1 },
              },
              bulkCompleted: {
                summary: "bulk.completed",
                value: {
                  event: "bulk.completed",
                  project: "demo-app",
                  data: { action: "approve", operation: OPERATION_ID, languages: ["vi"], matched: 42, changed: 40 },
                  at: T1,
                },
              },
              importCompleted: {
                summary: "import.completed",
                value: { event: "import.completed", project: "demo-app", data: EXAMPLE_IMPORT_RESULT, at: T1 },
              },
              translateCompleted: {
                summary: "translate.completed",
                value: { event: "translate.completed", project: "demo-app", data: EXAMPLE_TRANSLATE_RESULT, at: T1 },
              },
              commentCreated: {
                summary: "comment.created",
                value: {
                  event: "comment.created",
                  project: "demo-app",
                  data: { id: COMMENT_ID, thread: COMMENT_ID, namespace: "default", key: "home.start", language: "vi", text: "@someone, is this a verb?" },
                  at: T1,
                },
              },
              commentResolved: {
                summary: "comment.resolved",
                value: { event: "comment.resolved", project: "demo-app", data: { thread: COMMENT_ID, namespace: "default", key: "home.start", language: "vi" }, at: T3 },
              },
              deliveryPublished: {
                summary: "delivery.published",
                value: { event: "delivery.published", project: "demo-app", data: { id: STRINGS_ID, name: "Website", version: 12 }, at: T2 },
              },
              test: {
                summary: "test (POST /v1/projects/{slug}/webhooks/{id}/test)",
                value: { event: "test", project: "demo-app", data: { message: "locodeck webhook test" }, at: T1 },
              },
            },
          },
        },
      },
      responses: {
        "200": {
          description: "Any HTTP status is accepted. locodeck records it in the delivery log, follows no redirect and does not retry.",
        },
      },
    },
  },
};

// ---------- document ----------

function describeApi(origin: string): string {
  return [
    text(
      "locodeck is a self-hosted translation management system. This API manages projects, languages, keys, tags and",
      "translations, does one action on many keys and takes it back, imports and exports translation files, runs machine translation and QA checks, stores",
      "screenshots and comments for translators, publishes strings at an address for apps and delivers webhooks. The dashboard and the CLI use it too.",
    ),
    "## Authentication",
    "Send `Authorization: Bearer <token>`. Two kinds of tokens work on /v1:",
    [
      text(
        "- User personal access token (PAT), `ldk_pat_...`: returned by `POST /v1/auth/signup` and the ways to",
        "sign in (`POST /v1/auth/login`, `/v1/auth/code/verify`, `/v1/auth/providers/{provider}`), or created with `POST /v1/auth/tokens`. It acts as the user, with every scope,",
        "on every project the user owns or works in as a member of its owner's team.",
      ),
      text(
        "- Project API key, `ldk_prj_...`: created by the project owner or a member who may edit the project with",
        "`POST /v1/projects/{slug}/api-keys`.",
        "It is bound to one project and limited to its scopes: `read`, `write` and `translate`.",
      ),
    ].join("\n"),
    text(
      "A CLI or an AI agent can get a project API key without anyone copying it: `POST /v1/auth/device` starts a",
      "sign-in that the project's owner or a member who may edit the project approves in the browser, and `POST /v1/auth/device/token` collects the",
      "key once approved. `locodeck login --project <slug>` does both.",
    ),
    text(
      "Each operation lists the credentials it accepts in `x-credentials` (`user_pat`, `project_api_key`; empty",
      "for public operations). When a project API key may call it, `x-required-scope` lists every scope the key",
      "needs (an empty list means any key of the project). Accounts, tokens, project settings, API keys and",
      "OAuth consent need a user PAT. A missing or invalid token, or a project API key on a user-only operation,",
      "gets 401 `unauthorized`; a project API key without the needed scope, or used on another project, gets",
      "403 `forbidden`. OAuth access tokens (`ldk_oat_...`) only work on the MCP endpoint, not on /v1. A member",
      "whose access to a project is paused for want of seats gets 403 `seat_suspended` there (see Teams). A",
      "project API key a member created works only while that member has access to the project: otherwise it",
      "gets 401 `unauthorized`, or 403 `seat_suspended` while their seat is suspended.",
    ),
    text(
      "What a member may do in a project is their right there: `view`, `translate`, `review`, `edit` or `manage`, each",
      "with everything of the one before it, and for the middle three held to some languages if the owner says so.",
      "`x-required-permission` is the least right an operation takes, and is absent on those that only read, where viewing is enough. Without it",
      "the answer is 403 `forbidden` with `details.permission`, and `details.language` when the right is missing in one",
      "language only. A project API key has the right that the person who created it has now, within its scopes; one",
      "the owner created is held to its scopes alone. `GET /v1/projects/{slug}` shows both in `access`.",
    ),
    "## Errors",
    "Every error response uses the same JSON envelope; `details` is optional:",
    '```json\n{"error": {"code": "validation", "message": "Missing or invalid field: key", "details": {"field": "key"}}}\n```',
    text(
      "Codes: `validation` (400), `unauthorized` (401), `plan_limit` (402, see Plans), `forbidden` and",
      "`seat_suspended` (403, see Teams),",
      "`not_found` (404, also for unknown",
      "/v1 endpoints and for projects of other users the caller does not work in), `conflict` and `limit_reached` (409), `too_large` (413, 400 for a delivery), `would_be_empty` (400), `rate_limited` and `quota_exceeded`",
      "(429), `mt_unavailable` (502 or 503), `storage_unavailable` and `database_unavailable` (503), `read_only` (503, see Rate limits),",
      "`captcha_failed` (403) and `captcha_unavailable` (503) at sign-up, `access_denied` (403) and `expired`",
      "(410) when collecting a sign-in approved in the browser, `expired` (410) and `email_unavailable` (503)",
      "for a password reset or a login code, `wrong_code` (403) and `confirm_access` (409) for a login code,",
      "`email_unverified` (403), `account_exists` (409), `expired` (410) and `provider_unavailable` (502) when",
      "signing in with Google or GitHub, `sign_in_again` (403) when connecting one, `last_method` (409) when",
      "disconnecting one, `billing_disabled` (404) and",
      "`billing_unavailable` (502) for billing, `overloaded` (503) and `internal` (500).",
    ),
    text(
      "Any call can get 503 `overloaded` when the database has more to do than it can do at the moment, with",
      "`Retry-After` (seconds, also in `details.retry_after`). Wait that long. What only reads, an export and an import can",
      "then be sent again as they are, and the CLI does that by itself. Any other write may have been done already, so look",
      "before you send it again.",
    ),
    "## Rate limits",
    text(
      "Every call counts against an allowance of 100 units per 10 seconds: the user's (all of their tokens",
      "together), the project API key's, or the client address's when the request has no valid credentials.",
      "Reads with a project API key count per client address too, so each visitor of a page that loads",
      "translations with a read key has an allowance of their own. A read costs 1 unit and a write 2. An import",
      "adds 1 unit per 20 keys and translations it created or changed, and so do a change of the glossary, a bulk action,",
      "taking one back, renaming a tag and publishing a delivery, by the texts in it; deleting several keys at once and bringing keys back add 1 per 5 keys,",
      "machine translation 1 per 2 strings and a screenshot 1 per 256 KiB. Sign-in is limited to 10 attempts a",
      "minute per client address, and so are login codes typed in, Google or GitHub, setting a new password and",
      "deleting an account; sign-up, asking for a password reset link or a login code and starting a sign-in",
      "approved in the browser to 5. A signed-in account can check 10 of the codes such a sign-in shows a minute.",
    ),
    text(
      "Over the limit, a call gets 429 `rate_limited` with `Retry-After` (seconds, also in `details.retry_after`):",
      "wait that long and send it again. The CLI does this by itself. Machine translation also has daily limits,",
      "counted in characters of source text: one for the account that owns the project, 3,000,000 by default, and one",
      "for the whole instance, 6,000,000. What a dearer model does counts for as many as it costs. When one is used up, calls get 429 `quota_exceeded` until 00:00 UTC:",
      "`details.metric` is `mt_characters` and `details.scope` is `account` or `instance`.",
    ),
    text(
      "Writes have a daily budget too, counted in the database rows they write (table rows and index entries,",
      "as Cloudflare D1 counts them): one for each account, which a project API key shares with the project's",
      "owner, and one for the whole instance. By default an account may write 200,000 rows a UTC day and the",
      "instance 1,000,000. A new key with its first text writes about 12 rows, a new translation 8, a changed one",
      "4 and an unchanged one none. Once a budget is used up, POST, PUT and PATCH calls get 429 `quota_exceeded`",
      "until 00:00 UTC, with `writes` as `details.metric` and `account` or `instance` as `details.scope`; reads,",
      "exports, deletes, sign-in and sign-out still work. Taking an operation back and restoring keys go on up to twice",
      "the budget. Sign-ups pause too while the instance's budget is used up. An instance that sets a budget to 0 is",
      "read-only and answers 503 `read_only` instead.",
    ),
    text(
      `An account writes or changes at most ${COMMENTS_A_DAY} comments a UTC day, and those of a project API key count for the`,
      "project's owner. Then calls get 429 `quota_exceeded`, with `comments` as `details.metric`.",
    ),
    "## Plans",
    text(
      "An instance that sells locodeck as a service limits each account by its plan; a self-hosted instance",
      "without billing has no plan limits. A plan sets the words stored in all of the account's projects (the",
      "words of every translation, in every language, machine output included), the AI credits it gets each",
      "month (one credit is one source word machine translated into one language), the API keys it may have per",
      "project, and the seats for the people on its team (see Teams). Every account also starts with 1,000 AI",
      "credits. Those and purchased credits never expire and are spent after the plan's. Whoever writes to a",
      "project (its owner, a member of the owner's team, a project API key or a connected app) uses the owner's",
      "plan.",
    ),
    text(
      "A request that needs more than the plan allows gets 402 `plan_limit` and changes nothing.",
      "`details.limit` says which limit (`words`, `credits`, `api_keys` or `seats`); `details` also holds `plan`, `used`,",
      "`allowed`, `needed` and `upgrade_url`. Writes that keep or lower the words (shorter or empty texts) and",
      "deletes always work, and so does reading and exporting. Machine translation translates the strings the",
      "credits left pay for and defers the rest; background machine translation (auto_mt) stops quietly when",
      "credits or words run out.",
    ),
    text(
      "`GET /v1/auth/config` says whether the instance sells plans (`billing`). Polar takes the payments:",
      "`GET /v1/billing/plans` lists the plans, prices by the month and by the year, and AI credit packs,",
      "`GET /v1/billing` the account's plan,",
      "usage, credits and seats, `POST /v1/billing/checkout` opens a checkout (or switches a live subscription),",
      "`POST /v1/billing/seats` sets the seats of a Plus or Pro subscription and `POST /v1/billing/portal` opens",
      "Polar's customer portal. Plans, seats and credits change only as Polar reports them: with its signed",
      "webhook to `POST /v1/billing/webhook`, or to an hourly check for what a lost webhook left out. No",
      "account manages another.",
    ),
    "## Teams",
    text(
      "A project owner invites people by email into the projects they own (`POST /v1/team/invites`); no email is",
      "sent, so the owner shares the invite's url, which carries the secret accepting needs. The invited person",
      "also sees the invite under `GET /v1/invites` once signed in with that address, and accepts it with the",
      "link's secret (`POST /v1/invites/{id}/accept`), which puts them on the owner's team and into the invite's",
      "projects.",
      "`GET /v1/team` lists the owner's team and pending invites, `/v1/team/members/{userId}` changes a person's",
      "projects and rights or removes them, and `/v1/projects/{slug}/members` lists, adds, changes and removes the people of one",
      "project; a member leaves a project by removing themselves.",
    ),
    text(
      "The owner says what each member may do in each project, with the invite or later (`permission` and `languages`;",
      "see Authentication). Renaming and deleting a project and managing its members stay with the owner: members get",
      "403 `forbidden`. `GET /v1/projects` lists both owned and member projects with the caller's `role` and right. A",
      "change of a right, removing someone, or their leaving, takes effect at once.",
      "Project API keys and webhooks record who created them (`created_by`; for a webhook, whoever last",
      "pointed it at a new URL): one a member created works only while that member has access to the project,",
      "and is `paused` otherwise (its requests get 401, or 403 `seat_suspended` while the seat is suspended;",
      "nothing is delivered to a paused webhook). Nothing is deleted, and it works again once they have",
      "access again. Those the owner created always work. A CLI sign-in a member approved gives no key once",
      "they have lost access or the right to edit (403 `access_denied`). The same holds for a member who deletes their account, whose",
      "`created_by` then reads `Deleted account`.",
    ),
    text(
      "On an instance with plans, each person on a team and each pending invite holds one seat of the owner's",
      "plan, however many projects they work in. Plus and Pro sell seats (`seat_price` in",
      "`GET /v1/billing/plans`, bought with `POST /v1/billing/seats`); Free has none. An invite without a free",
      "seat gets 402 `plan_limit` (`details.limit` `seats`). When the",
      "plan has fewer seats than people (seats lowered in Polar, a failed payment, a subscription that ended),",
      "the people who joined last get 403 `seat_suspended` in the owner's projects until seats return; no data",
      "is deleted, and the owner can keep someone else instead (`PATCH /v1/team/members/{userId}` with",
      "`keep`). With billing off, teams are unlimited.",
    ),
    "## Many keys at once",
    text(
      "`POST /v1/projects/{slug}/bulk` does one action on many keys: approve, unapprove, copy or clear the texts of",
      "some languages, or tag, untag, move or delete the keys. It takes the names of the keys or the filter of the",
      "lists; `dry_run` tells how many it would change. A request goes over at most 500 keys, fewer for texts in more than 10 languages, and further ones with the",
      "same `operation` add to the same action. For 24 hours, `POST /v1/projects/{slug}/operations/{id}/undo` takes all of",
      "it back, except what somebody changed since. Deleting a key and machine translation answer with an `operation`",
      "too. Deleted keys stay in the trash for 30 days (`GET /v1/projects/{slug}/trash`), then they go for good.",
    ),
    "## QA checks",
    text(
      "`GET /v1/projects/{slug}/qa` checks the texts of one language, and `checks=1` adds the findings to the lists of",
      "translations. Each check has a code and a severity: an `error` breaks the app or loses a part of the text, a",
      "`warning` is worth a look, and `off` switches the check off, for the project or for one language (`checks`). Where a",
      "finding has one right answer, `fix` is the text put right, and `POST /v1/projects/{slug}/bulk` with the action `fix` writes it",
      "for many keys at once. `PUT /v1/projects/{slug}/qa/ignored` puts a finding out of sight that is no mistake.",
      "`POST /v1/projects/{slug}/qa/read` has AI read texts for spelling and grammar, for one AI credit per word on an",
      "instance with plans.",
    ),
    "## Translation memory",
    text(
      "The memory has the texts of all projects of one owner, and the entries of TMX files that they imported",
      "(`/v1/memory`). `GET /v1/projects/{slug}/memory` finds what was translated before for a text like the one at hand.",
      "Where a project has `memory_fill` on, an empty translation is filled when people approved one for the same base",
      "text, without AI and without credits. The text can come from another project of the owner, also from one that a member",
      "of this project cannot open; a project with `shares_memory` off keeps its texts to itself.",
    ),
    "## Comments and notifications",
    text(
      "Whoever can open a project can ask about a key with `POST /v1/projects/{slug}/comments`, in one language or as a whole,",
      "and answer there. `@` and a name tells somebody who is in the project; names that reached nobody come back in `not_found`.",
      "A thread is open until somebody closes it. The lists of keys and translations count the open threads (`comments`), and",
      "`comments=open` finds the keys that have some, in the lists, the checks, the exports and the filter of a bulk action. A",
      "project API key names nobody and is told no names, and one that only reads sees no comments, as it may stand in a public page.",
    ),
    text(
      "`GET /v1/notifications` has what is new for a person in all of their projects: comments, texts that wait and invites.",
      "`/v1/notifications/settings` says which emails they get. An email goes out about 20 seconds after a comment, unless it was",
      "read or deleted by then, and only to an address that its owner has shown to be theirs.",
    ),
    "## Deliveries",
    text(
      "A delivery puts strings of a project at an address, `url`, where apps get them without a key: `GET <url>/vi.json`, or",
      "`GET <url>/checkout/vi.json` for a namespace other than `default`. `GET <url>/index.json` has `version`, `published_at`,",
      "`languages` and `files`, the hash of each file by its name. What is there is public. Every answer has an `ETag`, except errors,",
      "allows requests from any origin and may be kept for 15 seconds. The address is not a part of this API: it takes GET and HEAD, no credentials, and",
      "300 requests in 10 seconds from one client address, and then answers 429.",
    ),
    text(
      "A change of a string, a tag or a language is published by itself, all together 3 seconds after the last request that wrote",
      `one, and the address shows it at most 10 seconds later. When the deliveries of an account have read ${ROWS_A_DAY / 1e6} million`,
      "database rows in a UTC day, their changes go out every 15 minutes. A delivery that would lose all of its strings keeps",
      "its version until somebody publishes it, and says so in `error`.",
      "Files in `xliff` and `apple-xliff` always have the texts of the base language beside the translations, also when",
      "`languages` leaves the base language out, and those in `po` have them for plurals.",
      `A version has at most ${MAX_BYTES / 1e6} MB. \`POST /v1/projects/{slug}/deliveries/{id}/versions/{version}/live\` brings an older one back.`,
    ),
    "## Pagination",
    text(
      "`GET /v1/projects/{slug}/keys`, `GET /v1/projects/{slug}/translations`,",
      "`GET /v1/projects/{slug}/translations/matrix` and `GET /v1/projects/{slug}/trash` are cursor paginated: send `limit` (1 to 200, default 50)",
      "and, for the next page, the previous response's `next_cursor` as `cursor`. `next_cursor` is null on the",
      "last page. Rows are ordered by namespace, then key name (byte order, so uppercase sorts before",
      "lowercase), and those of the trash by when they were deleted; the cursor marks the last row returned, so rows added or removed meanwhile do not shift",
      "the pages. Other lists return",
      "all rows at once, except translation history, operations and webhook deliveries, which return the latest 50, and",
      "comments and notifications, which have pages of at most 100, newest first.",
    ),
    "## Natural-key addressing",
    text(
      "Projects are addressed by slug, languages by tag (`vi`, `pt-BR`) and keys by name plus namespace, which",
      "defaults to `default` everywhere. Day-to-day reads and writes need no internal ids, for example",
      '`PUT /v1/projects/demo-app/translations` with `{"key": "home.title", "language": "vi", "text": "Tìm xe buýt"}`.',
      "Key names never contain `/`; percent-encode them when they appear in a path.",
    ),
    "## Idempotent writes",
    text(
      "Repeating `PUT /v1/projects/{slug}/translations`, `POST /v1/projects/{slug}/translations/review` or",
      "`POST /v1/projects/{slug}/import` changes nothing: the upsert reports `changed: false`, the import counts",
      "entries as `unchanged`, and unchanged texts keep their review state. Real changes are recorded in the",
      "translation history and announced to webhooks.",
    ),
    "## Agents and tools",
    [
      text(
        `- MCP server: \`${origin}/mcp\` (Streamable HTTP). Connect with OAuth (authorization server metadata at`,
        `\`${origin}/.well-known/oauth-authorization-server\`) or send a PAT or project API key as bearer token.`,
        "MCP tools run the operations described here. An app connected through OAuth acts as the user, limited to",
        "the scopes the user granted (`read`, `write`, `translate`).",
        "`locodeck mcp` offers the same tools to local MCP clients over stdio, bridged to this endpoint.",
      ),
      text(
        `- CLI: \`curl -fsSL ${origin}/install.sh | sh\` installs \`locodeck\` preconfigured for this instance`,
        `(PowerShell: \`irm ${origin}/install.ps1 | iex\`). Run \`locodeck help\` for the commands; every command`,
        "supports `--json`.",
      ),
      `- This document: \`${origin}/v1/openapi.json\`.`,
    ].join("\n"),
    "Every /v1 endpoint answers CORS requests from any origin. Authentication uses bearer tokens only, never cookies.",
  ].join("\n\n");
}

export function openApiDocument(origin: string): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: {
      title: "locodeck API",
      version: VERSION,
      summary: "Self-hosted translation management: projects, keys, translations, import and export, machine translation.",
      description: describeApi(origin),
      license: { name: "MIT", identifier: "MIT" },
    },
    servers: [{ url: origin, description: "The locodeck instance that served this document." }],
    security: [{ bearer: [] }],
    tags,
    paths,
    webhooks,
    components: {
      securitySchemes: {
        bearer: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "ldk_pat_... (user PAT) or ldk_prj_... (project API key)",
          description: text(
            "User personal access tokens (`ldk_pat_` followed by 48 hex characters) come from signup, login or",
            "`POST /v1/auth/tokens` and act as the user on every project the user owns or works in. Project API keys",
            "(`ldk_prj_` followed by 48 hex characters) come from `POST /v1/projects/{slug}/api-keys`, are bound to",
            "one project and carry the scopes `read`, `write` and/or `translate`. See `x-credentials` and",
            "`x-required-scope` on each operation.",
          ),
        },
      },
      schemas,
      parameters,
      responses,
    },
  };
}
