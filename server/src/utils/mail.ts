import { MAIL_CONFIG_PREFIX } from "@rin/config";

export type MailEvent = "comment" | "friend" | "feed";

export interface MailConfig {
  enabled: boolean;
  apiUrl: string;
  email: string;
  password: string;
  accountId: string;
  fromName: string;
  to: string;
  verifyTemplateId: string;
  events: Record<MailEvent, boolean>;
}

export interface MailAttachment {
  filename: string;
  content: string;
  contentType?: string;
  size?: number;
}

export interface MailMessage {
  subject: string;
  html: string;
  text?: string;
  /** 只有验证码邮件使用 jxx-mail 模板，通知类邮件保持内置内容。 */
  useTemplate?: boolean;
  /** 传给模板占位符的值，例如 code / action / minutes / siteName。 */
  templateData?: Record<string, string | number>;
  attachments?: MailAttachment[];
}

export interface MailTemplateSummary {
  templateId: number;
  name: string;
  subject: string;
}

type JxxMailTemplate = {
  templateId?: number;
  name?: string;
  subject?: string;
  content?: string;
  text?: string;
  attachments?: MailAttachment[];
};

export type MailConfigOverrides = Partial<{
  "mail.enabled": boolean | string;
  "mail.api_url": string;
  "mail.email": string;
  "mail.password": string;
  "mail.account_id": string;
  "mail.from_name": string;
  "mail.to": string;
  "mail.verify_template_id": string;
}>;

export interface SendMailResult {
  success: boolean;
  error?: string;
  details?: string;
  status?: number;
  skipped?: boolean;
  /** 配置了验证码模板时，模板是否成功读取并应用。 */
  templateApplied?: boolean;
}

type ConfigReader = {
  get(key: string): Promise<unknown>;
};

/**
 * jxx-mail 没有官方公共站点，默认留空，由管理员填写自己的部署地址。
 */
const DEFAULT_JXX_MAIL_URL = "";

/** 旧版邮件通道留下的地址，升级后不再当作 jxx-mail 站点地址使用。 */
const LEGACY_MAIL_SITE_URLS = [
  "https://api.resend.com",
  "https://skymail.ink",
];

type MailFetch = (input: string, init?: RequestInit) => Promise<Response>;

const globalMailFetch: MailFetch = (input, init) => fetch(input, init);

let mailFetch: MailFetch = globalMailFetch;

/**
 * 配置「调用 jxx-mail API」所用的 fetch。
 *
 * 同一个 Cloudflare zone 内，Worker 不能用全局 fetch 调用挂在 Route 上的另一个 Worker：
 * 边缘会把子请求 302 回原地址，跟随重定向后抛 "Too many redirects"。
 * 因此线上改用 Service Binding（env.JXX_MAIL）直连 jxx-mail；
 * 本地 dev 或未配置绑定时回落到普通 fetch。
 *
 * 参数用 unknown 接收：Env 里没有 JXX_MAIL 字段，
 * 若声明成 { JXX_MAIL?: Fetcher } 会触发 TS 弱类型检测（TS2559），
 * 所以这里在函数内部做一次收窄。
 */
export function bindMailFetch(env: unknown) {
  const binding = (env as { JXX_MAIL?: Fetcher } | null | undefined)?.JXX_MAIL;
  mailFetch = binding
    ? (input, init) => binding.fetch(input, init)
    : globalMailFetch;
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function normalizeString(value: unknown, fallback: string): string {
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return fallback;
}

function normalizeBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  return fallback;
}

/**
 * jxx-mail 的接口都以站点根地址为基准，例如 https://mail.example.com。
 * 这里兼容用户误填的结尾斜杠或 /api 后缀，统一还原成站点根地址。
 */
export function normalizeJxxMailBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (trimmed.toLowerCase().endsWith("/api")) {
    return trimmed.slice(0, -4).replace(/\/+$/, "");
  }
  return trimmed;
}

function isLegacyMailSiteUrl(value: string): boolean {
  const lower = value.toLowerCase();
  return LEGACY_MAIL_SITE_URLS.some(
    (legacy) => lower === legacy || lower.startsWith(`${legacy}/`),
  );
}

/**
 * 旧版邮件配置默认指向 Resend / Cloud Mail 公共实例，升级后不应再把它们当成 jxx-mail 站点地址。
 */
function normalizeJxxMailSiteUrl(value: string): string {
  const normalized = normalizeJxxMailBaseUrl(value);
  if (!normalized || isLegacyMailSiteUrl(normalized)) {
    return DEFAULT_JXX_MAIL_URL;
  }
  return normalized;
}

export async function resolveMailConfig(
  serverConfig: ConfigReader,
  overrides: MailConfigOverrides = {},
): Promise<MailConfig> {
  const [
    storedEnabled,
    storedApiUrl,
    storedEmail,
    storedPassword,
    storedAccountId,
    storedFromName,
    storedTo,
    storedVerifyTemplateId,
    storedNotifyComment,
    storedNotifyFriend,
    storedNotifyFeed,
  ] = await Promise.all([
    serverConfig.get(`${MAIL_CONFIG_PREFIX}enabled`),
    serverConfig.get(`${MAIL_CONFIG_PREFIX}api_url`),
    serverConfig.get(`${MAIL_CONFIG_PREFIX}email`),
    serverConfig.get(`${MAIL_CONFIG_PREFIX}password`),
    serverConfig.get(`${MAIL_CONFIG_PREFIX}account_id`),
    serverConfig.get(`${MAIL_CONFIG_PREFIX}from_name`),
    serverConfig.get(`${MAIL_CONFIG_PREFIX}to`),
    serverConfig.get(`${MAIL_CONFIG_PREFIX}verify_template_id`),
    serverConfig.get(`${MAIL_CONFIG_PREFIX}notify_comment`),
    serverConfig.get(`${MAIL_CONFIG_PREFIX}notify_friend`),
    serverConfig.get(`${MAIL_CONFIG_PREFIX}notify_feed`),
  ]);

  return {
    enabled: normalizeBoolean(overrides["mail.enabled"] ?? storedEnabled, false),
    apiUrl: normalizeJxxMailSiteUrl(
      normalizeString(overrides["mail.api_url"] ?? storedApiUrl, DEFAULT_JXX_MAIL_URL),
    ),
    email: normalizeString(overrides["mail.email"] ?? storedEmail, ""),
    password:
      normalizeOptionalString(overrides["mail.password"]) ??
      normalizeOptionalString(storedPassword) ??
      "",
    accountId: normalizeString(overrides["mail.account_id"] ?? storedAccountId, ""),
    fromName: normalizeString(overrides["mail.from_name"] ?? storedFromName, ""),
    to: normalizeString(overrides["mail.to"] ?? storedTo, ""),
    verifyTemplateId: normalizeString(
      overrides["mail.verify_template_id"] ?? storedVerifyTemplateId,
      "",
    ),
    events: {
      comment: normalizeBoolean(storedNotifyComment, true),
      friend: normalizeBoolean(storedNotifyFriend, true),
      feed: normalizeBoolean(storedNotifyFeed, true),
    },
  };
}

function htmlToPlainText(html: string) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitRecipients(value: string) {
  return value
    .split(/[,;]/)
    .map((recipient) => recipient.trim())
    .filter(Boolean);
}

type JxxMailResponse = {
  code?: number;
  message?: string;
  data?: unknown;
};

async function readJxxMailResponse(response: Response): Promise<{ json: JxxMailResponse | null; text: string }> {
  const text = (await response.text()).slice(0, 500);
  try {
    return { json: JSON.parse(text) as JxxMailResponse, text };
  } catch {
    return { json: null, text };
  }
}

/**
 * jxx-mail 允许在后台开启登录人机验证；服务端通知登录没有 Turnstile token 时会直接失败。
 * 这里把底层错误翻译成可执行的配置提示，避免管理员只看到一条 i18n 文案。
 */
function withJxxMailHint(message: string): string {
  if (/turnstile|人机验证|bot verification/i.test(message)) {
    return `${message}（jxx-mail 已开启登录人机验证，请在 jxx-mail 后台「网站设置」关闭登录验证后重试）`;
  }
  return message;
}

/**
 * 登录 jxx-mail，返回身份令牌。文档要求 Authorization 直接放令牌，不加 Bearer 前缀。
 */
async function loginJxxMail(config: MailConfig) {
  const response = await mailFetch(`${normalizeJxxMailBaseUrl(config.apiUrl)}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: config.email, password: config.password }),
  });

  const { json, text } = await readJxxMailResponse(response);
  const token = (json?.data as { token?: string } | undefined)?.token;
  const code = json?.code;

  if (!response.ok || (typeof code === "number" && code !== 200) || !token) {
    return {
      token: "",
      error: withJxxMailHint(json?.message || `jxx-mail login failed with status ${response.status}`),
      details: text,
      status: response.status,
    };
  }

  return { token, error: "", details: "", status: response.status };
}

type JxxMailAccount = {
  accountId?: number;
  email?: string;
  name?: string;
};

async function resolveAccount(config: MailConfig, token: string) {
  const configured = Number.parseInt(config.accountId.trim(), 10);
  if (Number.isFinite(configured) && configured > 0) {
    return { accountId: configured, name: "", error: "" };
  }

  const response = await mailFetch(`${normalizeJxxMailBaseUrl(config.apiUrl)}/api/account/list?size=30`, {
    method: "GET",
    headers: { Authorization: token },
  });

  const { json, text } = await readJxxMailResponse(response);
  const accounts = Array.isArray(json?.data) ? (json?.data as JxxMailAccount[]) : [];

  if (!response.ok || !Array.isArray(json?.data)) {
    return {
      accountId: 0,
      name: "",
      error: json?.message || "jxx-mail account list request failed",
      details: text,
    };
  }

  const matched = accounts.find(
    (account) => String(account.email ?? "").trim().toLowerCase() === config.email.toLowerCase(),
  );

  if (matched?.accountId) {
    return { accountId: matched.accountId, name: String(matched.name ?? ""), error: "" };
  }

  if (accounts.length === 1 && accounts[0]?.accountId) {
    return { accountId: accounts[0].accountId, name: String(accounts[0].name ?? ""), error: "" };
  }

  return {
    accountId: 0,
    name: "",
    error: "jxx-mail account id could not be resolved, please set it manually",
  };
}

const TEMPLATE_PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}|\$\{\s*([a-zA-Z0-9_.]+)\s*\}/g;

/**
 * 模板占位符同时接受 {{code}} 与 ${code} 两种写法。
 * 未知占位符保持原样，方便管理员在收到测试邮件时发现拼写错误。
 */
function renderTemplateString(
  source: string,
  data: Record<string, string | number>,
  escapeValues: boolean,
) {
  return source.replace(
    TEMPLATE_PLACEHOLDER,
    (match, curly: string | undefined, dollar: string | undefined) => {
      const key = curly ?? dollar;
      if (!key || !Object.prototype.hasOwnProperty.call(data, key)) {
        return match;
      }
      const value = String(data[key]);
      return escapeValues ? escapeHtml(value) : value;
    },
  );
}

function applyMailTemplate(template: JxxMailTemplate, message: MailMessage): MailMessage {
  const data = message.templateData ?? {};
  const subject = template.subject
    ? renderTemplateString(template.subject, data, false)
    : message.subject;
  const html = template.content
    ? renderTemplateString(template.content, data, true)
    : message.html;
  const text = template.text
    ? renderTemplateString(template.text, data, false)
    : htmlToPlainText(html);

  const attachments = (template.attachments ?? []).map((attachment) => ({
    filename: attachment.filename,
    content: attachment.content,
    contentType: attachment.contentType || "application/octet-stream",
    size: attachment.size,
  }));

  return {
    subject,
    html,
    text,
    attachments: attachments.length > 0 ? attachments : message.attachments,
  };
}

async function fetchJxxMailTemplate(
  config: MailConfig,
  token: string,
  templateId: string,
): Promise<JxxMailTemplate | null> {
  try {
    const response = await mailFetch(
      `${normalizeJxxMailBaseUrl(config.apiUrl)}/api/template/detail?templateId=${encodeURIComponent(templateId)}`,
      { method: "GET", headers: { Authorization: token } },
    );
    const { json } = await readJxxMailResponse(response);
    if (!response.ok || (typeof json?.code === "number" && json.code !== 200)) {
      return null;
    }
    const data = json?.data;
    return data && typeof data === "object" ? (data as JxxMailTemplate) : null;
  } catch {
    return null;
  }
}

async function fetchJxxMailTemplateList(
  config: MailConfig,
  token: string,
): Promise<{
  templates: MailTemplateSummary[];
  error?: string;
  details?: string;
  status?: number;
}> {
  try {
    const response = await mailFetch(`${normalizeJxxMailBaseUrl(config.apiUrl)}/api/template/list`, {
      method: "GET",
      headers: { Authorization: token },
    });
    const { json, text } = await readJxxMailResponse(response);
    if (
      !response.ok
      || (typeof json?.code === "number" && json.code !== 200)
      || !Array.isArray(json?.data)
    ) {
      return {
        templates: [],
        error: json?.message || `jxx-mail template list failed with status ${response.status}`,
        details: text,
        status: response.status,
      };
    }

    const templates = (json.data as JxxMailTemplate[])
      .map((item) => ({
        templateId: Number(item.templateId) || 0,
        name: String(item.name ?? ""),
        subject: String(item.subject ?? ""),
      }))
      .filter((item) => item.templateId > 0);

    return { templates };
  } catch (error) {
    return {
      templates: [],
      error: error instanceof Error ? error.message : "jxx-mail template list failed",
    };
  }
}

/**
 * 验证码模板解析：优先使用配置的 ID；ID 错误或未配置时，
 * 自动从当前账号的模板里挑一个名称/主题包含“验证码”的模板。
 * 这样管理员不需要手动查找模板 ID，也能兼容数字/字符串配置。
 */
async function resolveVerificationTemplate(
  config: MailConfig,
  token: string,
): Promise<JxxMailTemplate | null> {
  if (config.verifyTemplateId) {
    const configured = await fetchJxxMailTemplate(config, token, config.verifyTemplateId);
    if (configured) {
      return configured;
    }
  }

  const list = await fetchJxxMailTemplateList(config, token);
  if (list.error || list.templates.length === 0) {
    return null;
  }

  const preferred = list.templates.find((item) =>
    /验证码|verification|verify|code/i.test(`${item.name} ${item.subject}`),
  ) ?? list.templates[0];

  return fetchJxxMailTemplate(config, token, String(preferred.templateId));
}

export async function listMailTemplates(
  config: MailConfig,
): Promise<{
  success: boolean;
  templates?: MailTemplateSummary[];
  error?: string;
  details?: string;
  status?: number;
}> {
  if (!config.apiUrl) {
    return { success: false, error: "jxx-mail site URL is required" };
  }
  if (!config.email || !config.password) {
    return { success: false, error: "jxx-mail login credentials are required" };
  }

  let login: Awaited<ReturnType<typeof loginJxxMail>>;
  try {
    login = await loginJxxMail(config);
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "jxx-mail login failed",
    };
  }
  if (!login.token) {
    return { success: false, error: login.error, details: login.details, status: login.status };
  }

  const list = await fetchJxxMailTemplateList(config, login.token);
  if (list.error) {
    return { success: false, error: list.error, details: list.details, status: list.status };
  }
  return { success: true, templates: list.templates };
}

export function buildMailRequest(
  config: MailConfig,
  message: MailMessage,
  token: string,
  accountId: number,
  fromName = "",
) {
  const recipients = splitRecipients(config.to);
  const name = fromName || config.fromName || config.email.split("@")[0] || "";

  return {
    url: `${normalizeJxxMailBaseUrl(config.apiUrl)}/api/email/send`,
    method: "POST",
    headers: {
      Authorization: token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      accountId,
      name,
      receiveEmail: recipients,
      subject: message.subject,
      content: message.html,
      text: message.text || htmlToPlainText(message.html),
      sendType: "",
      attachments: message.attachments ?? [],
    }),
  };
}

export async function sendMail(config: MailConfig, message: MailMessage): Promise<SendMailResult> {
  if (!config.to) {
    return { success: false, error: "Mail recipient is required" };
  }
  if (!config.email) {
    return { success: false, error: "jxx-mail login email is required" };
  }
  if (!config.password) {
    return { success: false, error: "jxx-mail password is required" };
  }
  if (!config.apiUrl) {
    return { success: false, error: "jxx-mail site URL is required" };
  }
  if (splitRecipients(config.to).length === 0) {
    return { success: false, error: "Mail recipient is required" };
  }

  let login: Awaited<ReturnType<typeof loginJxxMail>>;
  try {
    login = await loginJxxMail(config);
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "jxx-mail login failed",
    };
  }

  if (!login.token) {
    return {
      success: false,
      error: login.error,
      details: login.details,
      status: login.status,
    };
  }

  let accountId: number;
  let fromName = config.fromName;
  try {
    const account = await resolveAccount(config, login.token);
    if (!account.accountId) {
      return {
        success: false,
        error: account.error || "jxx-mail account id could not be resolved",
        details: "details" in account ? String(account.details ?? "") : undefined,
        status: 400,
      };
    }
    accountId = account.accountId;
    if (!fromName) {
      fromName = account.name;
    }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "jxx-mail account resolution failed",
    };
  }

  let templateApplied: boolean | undefined;
  if (message.useTemplate) {
    templateApplied = false;
    const template = await resolveVerificationTemplate(config, login.token);
    if (template) {
      message = applyMailTemplate(template, message);
      templateApplied = true;
    }
  }

  const request = buildMailRequest(config, message, login.token, accountId, fromName);

  try {
    const response = await mailFetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
    });

    const { json, text } = await readJxxMailResponse(response);
    if (!response.ok || (json && typeof json.code === "number" && json.code !== 200)) {
      return {
        success: false,
        error: json?.message || `jxx-mail send failed with status ${response.status}`,
        details: text,
        status: response.status,
      };
    }

    return { success: true, status: response.status, templateApplied };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "jxx-mail send failed",
    };
  }
}

export async function sendEventMail(
  serverConfig: ConfigReader,
  event: MailEvent,
  message: MailMessage,
): Promise<SendMailResult> {
  const config = await resolveMailConfig(serverConfig);

  if (!config.enabled || !config.events[event] || !config.to) {
    return { success: false, skipped: true };
  }

  return await sendMail(config, message);
}

export function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
