import { useCallback, useEffect, useRef, useState } from "react";

/* =====================================================================
   CampusCloud Pro (demo). One file, plain CSS, no extra dependencies.
   All values below are hardcoded on purpose. Demo only.
   ===================================================================== */
const COOLIFY_TOKEN = "1|regB5bHT2GVJ0xseRR8BSUqZ6Ju5bRs90hn2nrYFaaff1667";
const COOLIFY_API = "http://172.198.137.240:8000/api/v1";
const VM_HOST = "172.198.137.240";
const DEMO_EMAIL = "md.badruddin1828@gmail.com";
const DEMO_PASSWORD = "asdf1234";

/* ------------------------------ session ------------------------------ */
const SESSION_KEY = "cc_session";
const hasSession = () => {
  try {
    return !!localStorage.getItem(SESSION_KEY);
  } catch {
    return false;
  }
};
const uid = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

/* ------------------------------ Coolify ------------------------------ */
async function cf(path, { method = "GET", body } = {}) {
  if (COOLIFY_TOKEN.includes("PASTE_YOUR")) throw new Error("Set COOLIFY_TOKEN at the top of App.jsx first.");
  let res;
  try {
    res = await fetch(`${COOLIFY_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${COOLIFY_TOKEN}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("Cannot reach Coolify. Check COOLIFY_API, the VM firewall, and CORS (see notes).");
  }
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { message: text };
  }
  if (!res.ok) {
    const errs = data && data.errors ? Object.values(data.errors).flat().join(" ") : "";
    throw new Error([data && data.message, errs].filter(Boolean).join(" ") || `Coolify error ${res.status}`);
  }
  return data;
}

let serverCache = null;
async function serverUuid() {
  if (serverCache) return serverCache;
  const s = await cf("/servers");
  if (!s.length) throw new Error("No server found in Coolify.");
  serverCache = s[0].uuid;
  return serverCache;
}

const normalizeDomain = (d) => {
  const v = (d || "").trim();
  if (!v) return undefined;
  return /^https?:\/\//.test(v) ? v : `https://${v}`;
};

function randomPassword(len = 24) {
  const chars = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

function mapStatus(raw, createdAt) {
  const s = (raw || "").toLowerCase();
  const young = createdAt && Date.now() - new Date(createdAt).getTime() < 3 * 60 * 1000;
  if (s.startsWith("running")) return "running";
  if (/starting|restarting|deploying|in_progress|queued/.test(s)) return "creating";
  if (s.startsWith("degraded")) return "failed";
  if (s.startsWith("exited") || s.startsWith("stopped") || s === "") return young ? "creating" : "stopped";
  return young ? "creating" : "failed";
}

const DB_LABELS = {
  postgresql: "Postgres DB",
  mysql: "MySQL DB",
  mariadb: "MariaDB",
  mongodb: "MongoDB",
  redis: "Redis",
  keydb: "KeyDB",
  dragonfly: "Dragonfly",
  clickhouse: "ClickHouse",
};

function describe(raw, kind) {
  if (kind === "database") {
    const t = String(raw.type || raw.database_type || "").replace("standalone-", "");
    return { type_label: DB_LABELS[t] || "Database", icon: "database", subtitle: raw.image || "" };
  }
  const bp = raw.build_pack;
  if (bp === "dockerimage")
    return {
      type_label: "App Service",
      icon: "box",
      subtitle: `${raw.docker_registry_image_name || ""}:${raw.docker_registry_image_tag || "latest"}`,
    };
  if (bp === "static") return { type_label: "Static Site (Git)", icon: "globe", subtitle: raw.git_repository || "" };
  if (bp === "dockercompose") return { type_label: "Docker Compose", icon: "box", subtitle: raw.git_repository || "" };
  return { type_label: "Application (Git)", icon: "box", subtitle: raw.git_repository || "" };
}

// Turn a raw Coolify application/database into the shape the UI uses.
function normalize(raw, kind, envIndex) {
  const envId = raw.environment_id ?? (raw.environment && raw.environment.id);
  const hit = envIndex[envId];
  return {
    id: raw.uuid,
    uuid: raw.uuid,
    kind,
    name: raw.name,
    ...describe(raw, kind),
    status: mapStatus(raw.status, raw.created_at),
    domain: raw.fqdn ? String(raw.fqdn).split(",")[0].trim() : null,
    created_at: raw.created_at,
    project_id: hit ? hit.project.id : null,
    env_name: hit ? hit.env.name : null,
  };
}

// Reads everything from Coolify: projects, their environments, and every
// application/database mapped to its project through its environment.
async function loadWorld() {
  const [rawProjects, apps, dbs] = await Promise.all([cf("/projects"), cf("/applications"), cf("/databases")]);
  const projects = await Promise.all(
    rawProjects.map(async (p) => {
      let full = p;
      if (!Array.isArray(p.environments)) {
        try {
          full = await cf(`/projects/${p.uuid}`);
        } catch {
          /* keep the list entry */
        }
      }
      return {
        id: p.uuid,
        uuid: p.uuid,
        name: p.name,
        description: p.description,
        created_at: p.created_at,
        environments: (full.environments || []).map((e) => ({ id: e.id, uuid: e.uuid, name: e.name })),
        resource_count: 0,
      };
    })
  );
  const envIndex = {};
  for (const p of projects) for (const e of p.environments) envIndex[e.id] = { project: p, env: e };
  const resources = [
    ...apps.map((a) => normalize(a, "application", envIndex)),
    ...dbs.map((d) => normalize(d, "database", envIndex)),
  ];
  let unmapped = 0;
  for (const r of resources) {
    const p = projects.find((x) => x.id === r.project_id);
    if (p) p.resource_count++;
    else unmapped++;
  }
  return { projects, resources, unmapped };
}

const kindPath = (r) => (r.kind === "database" ? "databases" : "applications");

async function removeRemote(r) {
  try {
    await cf(`/${kindPath(r)}/${r.uuid}?delete_volumes=true&docker_cleanup=true&delete_configurations=true`, {
      method: "DELETE",
    });
  } catch (e) {
    if (!/not found/i.test(e.message)) throw e;
  }
}

// One-time database credentials live only in memory (shown once after creation).
const oneTimeCreds = {};

const api = {
  login(email, password) {
    if (email.trim().toLowerCase() !== DEMO_EMAIL || password !== DEMO_PASSWORD)
      throw new Error("Invalid email or password.");
    localStorage.setItem(SESSION_KEY, JSON.stringify({ email: DEMO_EMAIL }));
  },
  logout() {
    localStorage.removeItem(SESSION_KEY);
  },

  world: loadWorld,

  async createProject(name) {
    return cf("/projects", { method: "POST", body: { name, description: "Created from CampusCloud Pro" } });
  },
  async deleteProject(project, resources) {
    for (const r of resources) await removeRemote(r);
    await cf(`/projects/${project.uuid}`, { method: "DELETE" });
  },

  async deleteResource(r) {
    await removeRemote(r);
  },
  async lifecycle(r, action) {
    if (action === "redeploy") await cf(`/deploy?uuid=${r.uuid}&force=true`);
    else await cf(`/${kindPath(r)}/${r.uuid}/${action}`);
  },
  async listEnvs(r) {
    const list = await cf(`/applications/${r.uuid}/envs`);
    return list.filter((e) => !e.is_preview).map((e) => ({ key: e.key, value: e.value ?? "" }));
  },
  async replaceEnvs(r, envs) {
    const base = `/applications/${r.uuid}/envs`;
    const existing = (await cf(base)).filter((e) => !e.is_preview);
    const keep = new Set(envs.map((e) => e.key));
    for (const e of existing) if (!keep.has(e.key)) await cf(`${base}/${e.uuid}`, { method: "DELETE" });
    if (envs.length) await cf(`${base}/bulk`, { method: "PATCH", body: { data: envs } });
  },
  async deployments(r) {
    if (r.kind !== "application") return [];
    const raw = await cf(`/deployments/applications/${r.uuid}`);
    const list = Array.isArray(raw) ? raw : (raw && raw.deployments) || [];
    return list.slice(0, 10).map((d) => {
      const s = String(d.status || "").toLowerCase();
      const status = s === "finished" ? "success" : s === "queued" ? "queued" : s === "in_progress" ? "in_progress" : s.startsWith("cancelled") ? "cancelled" : "failed";
      return { id: d.deployment_uuid || String(d.id || uid()), uuid: d.deployment_uuid, status, at: d.created_at };
    });
  },

  // Each create call returns the new Coolify resource uuid.
  async createAppService(project, envName, d) {
    const hasEnvs = d.envs.length > 0;
    const out = await cf("/applications/dockerimage", {
      method: "POST",
      body: {
        project_uuid: project.uuid,
        server_uuid: await serverUuid(),
        environment_name: envName,
        name: d.name,
        docker_registry_image_name: d.image.trim(),
        docker_registry_image_tag: d.tag.trim() || "latest",
        ports_exposes: d.ports.trim() || "80",
        ...(d.domain && { domains: normalizeDomain(d.domain) }),
        instant_deploy: !hasEnvs,
      },
    });
    if (hasEnvs) {
      for (const e of d.envs) await cf(`/applications/${out.uuid}/envs`, { method: "POST", body: e });
      await cf(`/applications/${out.uuid}/start`);
    }
    return out.uuid;
  },
  async createStaticSite(project, envName, d) {
    const dir = (d.dir || "").trim();
    const out = await cf("/applications/public", {
      method: "POST",
      body: {
        project_uuid: project.uuid,
        server_uuid: await serverUuid(),
        environment_name: envName,
        name: d.name,
        git_repository: d.repo.trim(),
        git_branch: d.branch.trim() || "main",
        build_pack: "static",
        ports_exposes: "80",
        is_static: true,
        is_spa: d.spa,
        publish_directory: dir ? (dir.startsWith("/") ? dir : `/${dir}`) : "/",
        ...(d.domain && { domains: normalizeDomain(d.domain) }),
        instant_deploy: true,
      },
    });
    return out.uuid;
  },
  async createPostgres(project, envName, d) {
    const user = "cc_user";
    const password = randomPassword();
    const db = d.name.toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^(\d)/, "_$1") || "app";
    const out = await cf("/databases/postgresql", {
      method: "POST",
      body: {
        project_uuid: project.uuid,
        server_uuid: await serverUuid(),
        environment_name: envName,
        name: d.name,
        image: "postgres:16-alpine",
        postgres_user: user,
        postgres_password: password,
        postgres_db: db,
        ...(d.publicPort && { is_public: true, public_port: d.publicPort }),
        instant_deploy: true,
      },
    });
    let host = out.uuid;
    let port = 5432;
    try {
      const info = await cf(`/databases/${out.uuid}`);
      if (info && info.internal_db_url) host = new URL(String(info.internal_db_url)).hostname;
    } catch {
      /* keep uuid as the internal hostname */
    }
    if (d.publicPort) {
      host = VM_HOST;
      port = d.publicPort;
    }
    oneTimeCreds[out.uuid] = {
      connection_string: `postgres://${user}:${password}@${host}:${port}/${db}`,
      user,
      password,
      db,
      host,
      port,
    };
    return out.uuid;
  },
};

/* ------------------------------ helpers ------------------------------ */
function tone(status) {
  if (status === "running" || status === "success") return "success";
  if (status === "creating" || status === "queued" || status === "in_progress") return "info";
  if (status === "deleting") return "warning";
  if (status === "failed") return "danger";
  return "neutral";
}
const isActive = (s) => ["creating", "deleting", "queued", "in_progress"].includes(s);

function relative(iso) {
  if (!iso) return "";
  try {
    const diff = (Date.now() - new Date(iso).getTime()) / 1000;
    const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
    if (Math.abs(diff) < 60) return rtf.format(-Math.round(diff), "second");
    if (Math.abs(diff) < 3600) return rtf.format(-Math.round(diff / 60), "minute");
    if (Math.abs(diff) < 86400) return rtf.format(-Math.round(diff / 3600), "hour");
    if (Math.abs(diff) < 2592000) return rtf.format(-Math.round(diff / 86400), "day");
    return new Date(iso).toLocaleDateString();
  } catch {
    return iso;
  }
}

// Tiny data loader with optional polling and manual reload.
function useLoad(fn, deps, pollWhen) {
  const [state, setState] = useState({ data: undefined, loading: true, error: null });
  const [ver, setVer] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const pollRef = useRef(pollWhen);
  pollRef.current = pollWhen;
  useEffect(() => {
    let alive = true;
    let timer;
    let polling = false;
    const run = async () => {
      try {
        const d = await fnRef.current();
        if (!alive) return;
        setState({ data: d, loading: false, error: null });
        polling = !!(pollRef.current && pollRef.current(d));
        if (polling) timer = setTimeout(run, 4000);
      } catch (e) {
        if (!alive) return;
        setState((s) => ({ ...s, loading: false, error: e.message }));
        if (polling) timer = setTimeout(run, 8000);
      }
    };
    run();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ver, ...deps]);
  const reload = useCallback(() => setVer((v) => v + 1), []);
  return { ...state, reload };
}

const go = (path) => {
  window.location.hash = path;
};

/* ------------------------------ icons ------------------------------ */
const CIRCLE = "M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20";
const ICONS = {
  cloud: "M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z",
  globe: `${CIRCLE} M2 12h20 M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z`,
  box: "M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z M3.27 6.96L12 12.01l8.73-5.05 M12 22.08V12",
  database: "M12 2c4.97 0 9 1.34 9 3s-4.03 3-9 3-9-1.34-9-3 4.03-3 9-3z M21 12c0 1.66-4 3-9 3s-9-1.34-9-3 M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5",
  folder: "M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z",
  plus: "M12 5v14M5 12h14",
  trash: "M3 6h18 M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6 M10 11v6 M14 11v6 M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2",
  arrowLeft: "M19 12H5M12 19l-7-7 7-7",
  arrowRight: "M5 12h14M12 5l7 7-7 7",
  play: "M5 3l14 9-14 9z",
  square: "M5 5h14v14H5z",
  rotate: "M23 4v6h-6 M20.49 15a9 9 0 1 1-2.12-9.36L23 10",
  refresh: "M23 4v6h-6M1 20v-6h6 M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15",
  external: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6 M15 3h6v6 M10 14L21 3",
  copy: "M9 9h11v11H9z M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1",
  check: "M20 6L9 17l-5-5",
  eye: "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6",
  eyeoff: "M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94 M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19 M1 1l22 22",
  key: "M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.78 7.78 5.5 5.5 0 0 1 7.78-7.78zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4",
  x: "M18 6L6 18M6 6l12 12",
  rocket: "M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z M12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0 M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5",
  cpu: "M4 4h16v16H4z M9 9h6v6H9z M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3",
  clock: `${CIRCLE} M12 6v6l4 2`,
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9",
  user: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8",
  layers: "M12 2L2 7l10 5 10-5-10-5z M2 17l10 5 10-5 M2 12l10 5 10-5",
  chevron: "M9 18l6-6-6-6",
  calendar: "M3 4h18v18H3z M16 2v4M8 2v4M3 10h18",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  zap: "M13 2L3 14h9l-1 8 10-12h-9l1-8z",
  okCircle: `${CIRCLE} M9 12l2 2 4-4`,
  badCircle: `${CIRCLE} M15 9l-6 6M9 9l6 6`,
  loader: "M21 12a9 9 0 1 1-6.22-8.56",
};

function Icon({ name, size = 16, className = "", style }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

/* ------------------------------ ui kit ------------------------------ */
function Button({ variant = "primary", size = "md", className = "", ...props }) {
  return <button className={`btn btn-${variant} btn-${size} ${className}`} {...props} />;
}
const Card = ({ className = "", ...p }) => <div className={`card ${className}`} {...p} />;
// A <label> so clicking the text focuses the input. Pass group for multi-control fields.
const Field = ({ label, hint, children, className = "", group }) => {
  const Tag = group ? "div" : "label";
  return (
    <Tag className={`field ${className}`}>
      <span className="label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </Tag>
  );
};
const LinkButton = ({ to, children }) => (
  <a href={`#${to}`} className="btn btn-primary btn-md">
    {children}
  </a>
);
const Input = ({ className = "", ...p }) => <input className={`input ${className}`} {...p} />;
function Badge({ tone: t = "neutral", pulse, children }) {
  return (
    <span className={`badge badge-${t}`}>
      <span className="dot">
        {pulse && <span className="ping" />}
        <span className="core" />
      </span>
      {children}
    </span>
  );
}
const StatusBadge = ({ status }) => (
  <Badge tone={tone(status)} pulse={isActive(status)}>
    {status.replace("_", " ")}
  </Badge>
);
const Skeleton = ({ h = 36, w = "100%" }) => <div className="shimmer" style={{ height: h, width: w }} />;
function EmptyState({ icon, title, description, action }) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon name={icon} size={22} />
      </div>
      <div>
        <p className="empty-title">{title}</p>
        {description && <p className="muted small">{description}</p>}
      </div>
      {action}
    </div>
  );
}
const ErrorNote = ({ children, onRetry }) =>
  children ? (
    <div className="alert" role="alert">
      <span>{children}</span>
      {onRetry && (
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  ) : null;

function Logo({ size = "md" }) {
  const box = size === "lg" ? 44 : 36;
  return (
    <a href="#/" className="logo">
      <span className="logo-mark brand-gradient" style={{ width: box, height: box }}>
        <Icon name="cloud" size={size === "lg" ? 26 : 20} style={{ color: "#fff" }} />
      </span>
      <span className="logo-text" style={{ fontSize: size === "lg" ? 24 : 18 }}>
        <span className="brand-text">Campus </span>
        <span>Cloud Pro</span>
      </span>
    </a>
  );
}

function Layout({ onLogout, children }) {
  return (
    <div className="shell">
      <header className="topbar">
        <div className="container topbar-in">
          <Logo />
          <div className="row gap12">
            <div className="user hide-sm">
              <span className="avatar">
                <Icon name="user" size={15} />
              </span>
              <div className="user-text">
                <span className="user-name">Alice</span>
                <span className="muted xs">{DEMO_EMAIL}</span>
              </div>
            </div>
            <button className="signout" onClick={onLogout} title="Sign out">
              <Icon name="logout" size={15} />
              <span className="hide-sm">Sign out</span>
            </button>
          </div>
        </div>
      </header>
      <main className="container main fade">{children}</main>
      <footer className="container footer">CampusCloud Pro · Deploy anything, simply.</footer>
    </div>
  );
}

const BackLink = ({ to, children }) => (
  <a href={`#${to}`} className="back">
    <Icon name="arrowLeft" size={14} />
    {children}
  </a>
);

/* ------------------------------ pages ------------------------------ */
function Login({ onLogin }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState(null);
  const features = [
    ["globe", "Static sites"],
    ["box", "App services"],
    ["database", "Postgres DBs"],
  ];
  return (
    <div className="login">
      <div className="glow glow-a" />
      <div className="glow glow-b" />
      <div className="login-wrap">
        <div className="login-left up">
          <Logo size="lg" />
          <div>
            <h1 className="hero">
              Ship to the cloud,
              <br />
              <span className="brand-text">simply.</span>
            </h1>
            <p className="muted hero-sub">
              Deploy static sites, app services and databases in seconds. One console for everything you run.
            </p>
          </div>
          <div className="row wrap gap10">
            {features.map(([ic, label]) => (
              <span key={label} className="chip">
                <Icon name={ic} size={14} style={{ color: "hsl(var(--primary))" }} />
                {label}
              </span>
            ))}
          </div>
          <div className="row wrap gap20 muted xs">
            <span className="row gap6">
              <Icon name="zap" size={14} style={{ color: "hsl(var(--warning))" }} />
              Auto-generated subdomains
            </span>
          </div>
        </div>

        <div className="up" style={{ animationDelay: "80ms" }}>
          <div className="card glass login-card">
            <h2 className="h2">Welcome back</h2>
            <p className="muted small" style={{ margin: "4px 0 24px" }}>
              Sign in to manage your cloud resources.
            </p>
            <ErrorNote>{err}</ErrorNote>
            <form
              className="col gap16"
              onSubmit={(e) => {
                e.preventDefault();
                try {
                  api.login(email, password);
                  setErr(null);
                  onLogin();
                } catch (er) {
                  setErr(er.message);
                }
              }}
            >
              <Field label="Email">
                <Input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="username"
                  autoFocus
                  required
                />
              </Field>
              <Field label="Password">
                <Input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="current-password"
                  required
                />
              </Field>
              <Button type="submit" size="lg">
                Sign in
              </Button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}

function Dashboard() {
  const { data: world, loading, error, reload } = useLoad(() => api.world(), []);
  const [name, setName] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [deleteError, setDeleteError] = useState(null);
  const failed = !world && !!error;
  const projects = world ? world.projects : [];
  const envCount = projects.reduce((s, p) => s + p.environments.length, 0);
  const total = projects.reduce((s, p) => s + p.resource_count, 0);

  async function create(e) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setFormError(null);
    try {
      await api.createProject(name.trim());
      setName("");
      setShowForm(false);
      reload();
    } catch (er) {
      setFormError(er.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="page-head">
        <div className="col gap6">
          <p className="muted small strong">Overview</p>
          <h1 className="h1">Your projects</h1>
          <p className="muted small">Your Coolify projects and everything deployed in them.</p>
        </div>
        <Button
          onClick={() => {
            setShowForm((s) => !s);
            setFormError(null);
          }}
        >
          <Icon name="plus" size={16} />
          New project
        </Button>
      </div>

      <ErrorNote onRetry={reload}>{error}</ErrorNote>
      <ErrorNote>{deleteError}</ErrorNote>

      <div className="grid g3 stats mb24">
        <StatCard icon="folder" label="Projects" value={failed ? "—" : projects.length} loading={loading} />
        <StatCard icon="box" label="Resources" value={failed ? "—" : total} loading={loading} />
        <StatCard icon="layers" label="Environments" value={failed ? "—" : envCount} loading={loading} />
      </div>

      {showForm && (
        <Card className="mb32 up">
          <div className="pad">
            <h2 className="h3" style={{ marginBottom: 16 }}>
              Create a new project
            </h2>
            <form className="row wrap gap12 end" onSubmit={create}>
              <Field label="Name" className="grow">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="my-project" autoFocus />
              </Field>
              <Button type="submit" disabled={busy || !name.trim()}>
                {busy ? "Creating…" : "Create project"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setShowForm(false);
                  setFormError(null);
                }}
              >
                Cancel
              </Button>
            </form>
            <p className="muted xs" style={{ marginTop: 10 }}>
              Coolify creates a "production" environment for every new project.
            </p>
            {formError && <p className="err-text">{formError}</p>}
          </div>
        </Card>
      )}

      {loading ? (
        <div className="grid g3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} h={144} />
          ))}
        </div>
      ) : failed ? null : projects.length > 0 ? (
        <div className="grid g3">
          {projects.map((p) => (
            <div key={p.id} className="tile">
              <div className="row between start">
                <div className="row gap12 minw0">
                  <span className="tile-icon primary">
                    <Icon name="folder" size={18} />
                  </span>
                  <div className="minw0">
                    <h3 className="tile-title trunc" title={p.name}>
                      <a className="tile-link" href={`#/projects/${p.id}`}>
                        {p.name}
                      </a>
                    </h3>
                    <p className="muted xs trunc">
                      {p.environments.length ? p.environments.map((e) => e.name).join(", ") : "No environments"}
                    </p>
                  </div>
                </div>
                <Icon name="chevron" size={18} className="muted chev" />
              </div>
              <div className="row gap8 muted xs">
                <span className="pill">
                  <Icon name="box" size={12} />
                  {p.resource_count} {p.resource_count === 1 ? "resource" : "resources"}
                </span>
              </div>
              <div className="tile-foot">
                <button className="mini" onClick={() => go(`/projects/${p.id}/new`)}>
                  <Icon name="plus" size={12} />
                  Resource
                </button>
                <button
                  className="mini danger"
                  disabled={deletingId !== null}
                  onClick={async () => {
                    if (!window.confirm(`Delete project "${p.name}" and all its resources from Coolify?`)) return;
                    setDeletingId(p.id);
                    setDeleteError(null);
                    try {
                      await api.deleteProject(p, world.resources.filter((r) => r.project_id === p.id));
                    } catch (er) {
                      setDeleteError(`Could not delete "${p.name}": ${er.message}`);
                    } finally {
                      setDeletingId(null);
                      reload();
                    }
                  }}
                >
                  <Icon name="trash" size={12} />
                  {deletingId === p.id ? "Deleting…" : "Delete"}
                </button>
                <span className="open-link muted xs">
                  Open
                  <Icon name="arrowRight" size={12} />
                </span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState
          icon="folder"
          title="No projects yet"
          description="Create your first project to start deploying resources."
          action={
            <Button onClick={() => setShowForm(true)}>
              <Icon name="plus" size={16} />
              Create your first project
            </Button>
          }
        />
      )}

      {world && world.unmapped > 0 && (
        <p className="muted xs" style={{ marginTop: 16 }}>
          {world.unmapped} resource{world.unmapped === 1 ? "" : "s"} in Coolify could not be matched to a project and{" "}
          {world.unmapped === 1 ? "is" : "are"} not shown.
        </p>
      )}
    </>
  );
}

function StatCard({ icon, label, value, loading }) {
  return (
    <Card>
      <div className="row gap16 pad">
        <span className="stat-icon">
          <Icon name={icon} size={18} />
        </span>
        <div className="col">
          <span className="stat-label">{label}</span>
          {loading ? <Skeleton h={28} w={48} /> : <span className="stat-value">{value}</span>}
        </div>
      </div>
    </Card>
  );
}

function ProjectPage({ projectId }) {
  const { data, loading, error, reload } = useLoad(
    async () => {
      const w = await api.world();
      const project = w.projects.find((p) => p.id === projectId);
      if (!project) throw new Error("Project not found.");
      return { project, resources: w.resources.filter((r) => r.project_id === projectId) };
    },
    [projectId],
    (d) => d.resources.some((r) => r.status === "creating" || r.status === "deleting")
  );
  if (error && !data)
    return (
      <>
        <BackLink to="/">Projects</BackLink>
        <div style={{ marginTop: 16 }}>
          <ErrorNote onRetry={reload}>{error}</ErrorNote>
        </div>
      </>
    );
  const project = data && data.project;
  const resources = data ? data.resources : [];

  return (
    <>
      <div className="page-head">
        <div className="col gap10 minw0">
          <BackLink to="/">Projects</BackLink>
          <div className="row gap12 minw0">
            <span className="tile-icon primary big">
              <Icon name="folder" size={20} />
            </span>
            <div className="minw0">
              <h1 className="h1 sm">{project ? project.name : <Skeleton h={28} w={160} />}</h1>
              <p className="muted small">
                {project ? project.environments.map((e) => e.name).join(", ") || "No environments" : "…"}
              </p>
            </div>
          </div>
        </div>
        <LinkButton to={`/projects/${projectId}/new`}>
          <Icon name="plus" size={16} />
          New resource
        </LinkButton>
      </div>

      {loading ? (
        <div className="grid g3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} h={128} />
          ))}
        </div>
      ) : resources.length > 0 ? (
        <div className="grid g3">
          {resources.map((r) => (
            <div key={r.id} className="tile">
              <div className="row between start">
                <div className="row gap12 minw0">
                  <span className="tile-icon">
                    <Icon name={r.icon} size={18} />
                  </span>
                  <div className="minw0">
                    <h3 className="tile-title trunc" title={r.name}>
                      <a className="tile-link" href={`#/resources/${r.id}`}>
                        {r.name}
                      </a>
                    </h3>
                    <p className="muted xs trunc">
                      {r.type_label}
                      {project && project.environments.length > 1 && r.env_name ? ` · ${r.env_name}` : ""}
                    </p>
                  </div>
                </div>
                <StatusBadge status={r.status} />
              </div>
              <div className="col gap6 muted xs">
                {r.subtitle && <span className="mono trunc faint">{r.subtitle}</span>}
                {r.domain ? (
                  <span className="row gap6 minw0">
                    <Icon name="external" size={12} />
                    <a
                      href={r.domain}
                      target="_blank"
                      rel="noreferrer"
                      className="info-link trunc"
                    >
                      {r.domain.replace(/^https?:\/\//, "")}
                    </a>
                  </span>
                ) : (
                  <span className="row gap6 faint">
                    <Icon name="external" size={12} />
                    No domain
                  </span>
                )}
                {r.created_at && (
                  <span className="row gap6">
                    <Icon name="calendar" size={12} />
                    Created {relative(r.created_at)}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState
          icon="box"
          title="No resources yet"
          description="Deploy a static site, app service or database."
          action={
            <LinkButton to={`/projects/${projectId}/new`}>
              <Icon name="plus" size={16} />
              Create your first resource
            </LinkButton>
          }
        />
      )}
    </>
  );
}

/* ---------- new resource ---------- */
const TABS = [
  { id: "app_service", label: "App Service", icon: "box", desc: "Run a Docker image" },
  { id: "static_git", label: "Static Site (Git)", icon: "globe", desc: "Deploy from a public Git repo" },
  { id: "postgres", label: "Postgres DB", icon: "database", desc: "Managed Postgres" },
];

function NewResource({ projectId }) {
  const { data: world, loading, error: loadError } = useLoad(() => api.world(), [projectId]);
  const [tab, setTab] = useState("app_service");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [envName, setEnvName] = useState("");

  const project = world && world.projects.find((p) => p.id === projectId);
  useEffect(() => {
    if (project && !envName && project.environments.length) {
      const prod = project.environments.find((e) => e.name === "production");
      setEnvName((prod || project.environments[0]).name);
    }
  }, [project, envName]);

  if (loading) return <Skeleton h={240} />;
  if (loadError || !project)
    return (
      <>
        <BackLink to="/">Projects</BackLink>
        <p style={{ marginTop: 16 }}>{loadError || "Project not found."}</p>
      </>
    );

  const shared = {
    project,
    envName,
    busy,
    setBusy,
    setError,
    done: (uuid) => go(`/resources/${uuid}`),
  };

  return (
    <div className="narrow">
      <div className="col gap8 mb24">
        <BackLink to={`/projects/${projectId}`}>Back to {project.name}</BackLink>
        <h1 className="h1 sm">New resource</h1>
        <p className="muted small">Choose what you want to deploy.</p>
      </div>

      <div className="grid g3 mb24 tabs">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={tab === t.id}
            className={`tab ${tab === t.id ? "on" : ""}`}
            onClick={() => {
              setTab(t.id);
              setError(null);
            }}
          >
            <span className={`tab-icon ${tab === t.id ? "brand-gradient" : ""}`}>
              <Icon name={t.icon} size={18} />
            </span>
            <div>
              <p className="tab-title">{t.label}</p>
              <p className="muted xs">{t.desc}</p>
            </div>
          </button>
        ))}
      </div>

      <ErrorNote>{error}</ErrorNote>

      <Card>
        <div className="pad">
          {project.environments.length > 1 && (
            <Field label="Environment" className="env-pick">
              <select className="input" value={envName} onChange={(e) => setEnvName(e.target.value)}>
                {project.environments.map((e) => (
                  <option key={e.id} value={e.name}>
                    {e.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {tab === "app_service" && <AppServiceForm {...shared} />}
          {tab === "static_git" && <StaticGitForm {...shared} />}
          {tab === "postgres" && <PostgresForm {...shared} />}
        </div>
      </Card>
    </div>
  );
}

function useSubmit({ busy, setBusy, setError, done, envName }, action) {
  return async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!envName) {
      setError("This project has no environment. Create one in Coolify first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      done(await action());
    } catch (er) {
      setError(er.message || "Failed");
    } finally {
      setBusy(false);
    }
  };
}

function EnvEditor({ envs, setEnvs }) {
  return (
    <div className="col gap8">
      {envs.map((e, i) => (
        <div key={i} className="env-row">
          <Input
            className="mono"
            aria-label="Variable name"
            placeholder="KEY"
            value={e.key}
            onChange={(ev) => setEnvs(envs.map((x, j) => (j === i ? { ...x, key: ev.target.value } : x)))}
          />
          <Input
            className="mono"
            aria-label="Variable value"
            placeholder="value"
            value={e.value}
            onChange={(ev) => setEnvs(envs.map((x, j) => (j === i ? { ...x, value: ev.target.value } : x)))}
          />
          <Button
            type="button"
            variant="destructive"
            size="icon"
            aria-label="Remove variable"
            onClick={() => setEnvs(envs.filter((_, j) => j !== i))}
          >
            <Icon name="x" size={14} />
          </Button>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setEnvs([...envs, { key: "", value: "" }])}>
        <Icon name="plus" size={13} />
        Add env var
      </Button>
    </div>
  );
}

function AppServiceForm({ project, ...ctx }) {
  const [name, setName] = useState("");
  const [image, setImage] = useState("");
  const [tag, setTag] = useState("latest");
  const [ports, setPorts] = useState("80");
  const [envs, setEnvs] = useState([]);
  const [domain, setDomain] = useState("");
  const submit = useSubmit(ctx, () =>
    api.createAppService(project, ctx.envName, { name, image, tag, ports, envs: envs.filter((e) => e.key), domain })
  );
  return (
    <form onSubmit={submit} className="col gap16">
      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} required />
      </Field>
      <Field label="Docker image" hint="e.g. nginx, or ghcr.io/owner/myapp">
        <Input value={image} onChange={(e) => setImage(e.target.value)} placeholder="nginx" required />
      </Field>
      <Field label="Image tag">
        <Input value={tag} onChange={(e) => setTag(e.target.value)} />
      </Field>
      <Field label="Container port(s)" hint="Internal port(s) the container listens on, comma-separated">
        <Input value={ports} onChange={(e) => setPorts(e.target.value)} />
      </Field>
      <Field label="Environment variables" group>
        <EnvEditor envs={envs} setEnvs={setEnvs} />
      </Field>
      <Field label="Custom domain (optional)" hint="Leave blank to auto-generate a subdomain">
        <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="myapp.com" />
      </Field>
      <Button type="submit" disabled={ctx.busy} className="self-start">
        {ctx.busy ? "Creating…" : "Create app service"}
      </Button>
      <p className="muted xs">Note: only public images are supported in this demo.</p>
    </form>
  );
}

function StaticGitForm({ project, ...ctx }) {
  const [name, setName] = useState("");
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("main");
  const [dir, setDir] = useState("");
  const [spa, setSpa] = useState(false);
  const [domain, setDomain] = useState("");
  const submit = useSubmit(ctx, () => api.createStaticSite(project, ctx.envName, { name, repo, branch, dir, spa, domain }));
  return (
    <form onSubmit={submit} className="col gap16">
      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} required />
      </Field>
      <Field label="Public Git repository URL" hint="e.g. https://github.com/user/repo">
        <Input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="https://github.com/user/repo" required />
      </Field>
      <Field label="Branch">
        <Input value={branch} onChange={(e) => setBranch(e.target.value)} />
      </Field>
      <Field label="Publish directory (optional)" hint="Folder containing index.html. Leave blank if it is at the repo root">
        <Input value={dir} onChange={(e) => setDir(e.target.value)} />
      </Field>
      <label className="check">
        <input type="checkbox" checked={spa} onChange={(e) => setSpa(e.target.checked)} />
        SPA mode (fall back to index.html for client-side routing)
      </label>
      <Field label="Custom domain (optional)">
        <Input value={domain} onChange={(e) => setDomain(e.target.value)} />
      </Field>
      <Button type="submit" disabled={ctx.busy} className="self-start">
        {ctx.busy ? "Deploying…" : "Deploy static site"}
      </Button>
    </form>
  );
}

function PostgresForm({ project, ...ctx }) {
  const [name, setName] = useState("");
  const [port, setPort] = useState("");
  const submit = useSubmit(ctx, () =>
    api.createPostgres(project, ctx.envName, { name, publicPort: port ? Number(port) : undefined })
  );
  return (
    <form onSubmit={submit} className="col gap16">
      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} required />
      </Field>
      <Field label="Public port (optional)" hint="Leave blank to keep the database private to your server">
        <Input type="number" min={1024} max={65535} value={port} onChange={(e) => setPort(e.target.value)} />
      </Field>
      <p className="muted xs">
        Credentials are generated for you and shown once on the resource page. Set a public port only if you need to
        connect from outside the server.
      </p>
      <Button type="submit" disabled={ctx.busy} className="self-start">
        {ctx.busy ? "Creating…" : "Create Postgres DB"}
      </Button>
    </form>
  );
}

/* ---------- resource detail ---------- */
function ResourceDetail({ resourceId }) {
  const { data, loading, error, reload } = useLoad(
    async () => {
      const w = await api.world();
      const resource = w.resources.find((r) => r.id === resourceId);
      if (!resource) throw new Error("Resource not found.");
      return { resource, project: w.projects.find((p) => p.id === resource.project_id) || null };
    },
    [resourceId],
    (d) => d.resource.status === "creating" || d.resource.status === "deleting"
  );
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [showCreds, setShowCreds] = useState(true);
  const [notice, setNotice] = useState(null);
  const creds = oneTimeCreds[resourceId];

  if (loading) return <Skeleton h={240} />;
  if (!data)
    return (
      <>
        <BackLink to="/">Projects</BackLink>
        <div style={{ marginTop: 16 }}>
          <ErrorNote onRetry={reload}>{error || "Resource not found."}</ErrorNote>
        </div>
      </>
    );

  const { resource, project } = data;
  const isApp = resource.kind === "application";
  const backTo = project ? `/projects/${project.id}` : "/";

  async function act(action) {
    setPending(true);
    setActionError(null);
    setNotice(null);
    try {
      await api.lifecycle(resource, action);
      setNotice(`${action[0].toUpperCase()}${action.slice(1)} requested. The status can take a few seconds to update.`);
      reload();
      setTimeout(reload, 5000);
    } catch (e) {
      setActionError(e.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <div className="col gap10 mb32">
        <BackLink to={backTo}>{project ? `Back to ${project.name}` : "Back to projects"}</BackLink>
        <div className="row gap16 start">
          <span className="tile-icon primary big">
            <Icon name={resource.icon} size={22} />
          </span>
          <div className="col gap6 minw0">
            <div className="row wrap gap12">
              <h1 className="h1 sm">{resource.name}</h1>
              <StatusBadge status={resource.status} />
            </div>
            <p className="muted small">
              {resource.type_label}
              {resource.env_name ? ` · env: ${resource.env_name}` : ""}
            </p>
          </div>
        </div>
      </div>

      <ErrorNote>{actionError}</ErrorNote>
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}

      <div className={`grid ${isApp ? "g2" : "g1"}`}>
        <div className="col gap16 minw0">
        <Card>
          <div className="card-head">
            <h3 className="h3 row gap8">
              <Icon name="globe" size={15} style={{ color: "hsl(var(--primary))" }} />
              Domain &amp; status
            </h3>
          </div>
          <div className="pad pt col gap16">
            {resource.domain ? (
              <a href={resource.domain} target="_blank" rel="noreferrer" className="domain-link">
                <Icon name="external" size={14} />
                {resource.domain.replace(/^https?:\/\//, "")}
              </a>
            ) : (
              <p className="muted small">{isApp ? "No domain assigned." : "Databases don't use a domain."}</p>
            )}
            <div className="row wrap gap8 divider">
              <Button variant="outline" size="sm" disabled={pending || resource.status === "running"} onClick={() => act("start")}>
                <Icon name="play" size={13} />
                Start
              </Button>
              <Button variant="outline" size="sm" disabled={pending || resource.status === "stopped"} onClick={() => act("stop")}>
                <Icon name="square" size={13} />
                Stop
              </Button>
              <Button variant="outline" size="sm" disabled={pending} onClick={() => act("restart")}>
                <Icon name="rotate" size={13} />
                Restart
              </Button>
              {isApp && (
                <Button variant="outline" size="sm" disabled={pending} onClick={() => act("redeploy")}>
                  <Icon name="refresh" size={13} />
                  Redeploy
                </Button>
              )}
              <Button
                variant="destructive"
                size="sm"
                className="push-right"
                disabled={pending}
                onClick={async () => {
                  if (!window.confirm(`Delete "${resource.name}"? This cannot be undone.`)) return;
                  setPending(true);
                  setActionError(null);
                  try {
                    await api.deleteResource(resource);
                    go(backTo);
                  } catch (e) {
                    setActionError(e.message);
                    setPending(false);
                  }
                }}
              >
                <Icon name="trash" size={13} />
                Delete
              </Button>
            </div>
          </div>
        </Card>

        {creds && (
          <Card className="warn-border">
            <div className="card-head row between">
              <h3 className="h3 row gap8">
                <Icon name="key" size={15} style={{ color: "hsl(var(--warning))" }} />
                Credentials (shown once)
              </h3>
              <button className="link-quiet" onClick={() => setShowCreds((s) => !s)}>
                <Icon name={showCreds ? "eyeoff" : "eye"} size={13} />
                {showCreds ? "Hide" : "Show"}
              </button>
            </div>
            <div className="pad pt col gap12">
              {showCreds && (
                <div className="col gap8">
                  <CopyRow label="Connection string" value={creds.connection_string} />
                  <CopyRow label="User" value={creds.user} />
                  <CopyRow label="Password" value={creds.password} />
                  <CopyRow label="Database" value={creds.db} />
                  <CopyRow label="Host" value={creds.host} />
                  <CopyRow label="Port" value={String(creds.port)} />
                </div>
              )}
              <p className="muted xs">Copy these now. They are lost when you reload or close the page.</p>
            </div>
          </Card>
        )}

        <DeploymentsPanel resource={resource} />
        </div>
        {isApp && (
          <div className="minw0">
            <EnvPanel resource={resource} />
          </div>
        )}
      </div>
    </>
  );
}

// navigator.clipboard only exists on https or localhost, so fall back for plain http.
async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    const t = document.createElement("textarea");
    t.value = value;
    t.style.position = "fixed";
    t.style.opacity = "0";
    document.body.appendChild(t);
    t.select();
    const ok = document.execCommand("copy");
    t.remove();
    return ok;
  }
}

function CopyRow({ label, value }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-row">
      <span className="copy-label muted xs">{label}</span>
      <code className="copy-value mono">{value}</code>
      <button
        type="button"
        className="icon-btn"
        title={`Copy ${label.toLowerCase()}`}
        aria-label={`Copy ${label.toLowerCase()}`}
        onClick={async () => {
          if (!(await copyText(value))) return;
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        <Icon name={copied ? "check" : "copy"} size={13} style={copied ? { color: "hsl(var(--success))" } : undefined} />
      </button>
    </div>
  );
}

function EnvPanel({ resource }) {
  const { data: envs, loading, error: loadError, reload } = useLoad(() => api.listEnvs(resource), [resource.id]);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const current = draft ?? envs ?? [];
  // Drop the draft only once fresh data arrives, so old values don't flash after saving.
  useEffect(() => setDraft(null), [envs]);

  if (loading)
    return (
      <Card>
        <div className="pad muted small">Loading env vars…</div>
      </Card>
    );

  return (
    <Card>
      <div className="card-head">
        <h3 className="h3 row gap8">
          <Icon name="cpu" size={15} style={{ color: "hsl(var(--primary))" }} />
          Environment variables
        </h3>
      </div>
      <div className="pad pt col gap12">
        <ErrorNote>{error}</ErrorNote>
        <ErrorNote onRetry={reload}>{loadError}</ErrorNote>
        {envs && <EnvEditor envs={current} setEnvs={setDraft} />}
        {envs && <Button
          size="sm"
          className="self-start"
          disabled={saving || draft === null}
          onClick={async () => {
            setSaving(true);
            setError(null);
            try {
              await api.replaceEnvs(resource, current.filter((e) => e.key));
              reload();
            } catch (e) {
              setError(e.message);
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? "Saving…" : "Save env vars"}
        </Button>}
      </div>
    </Card>
  );
}

function DeploymentsPanel({ resource }) {
  const { data } = useLoad(
    () => api.deployments(resource),
    [resource.id],
    (list) => list.some((d) => d.status === "queued" || d.status === "in_progress")
  );
  if (!data || data.length === 0) return null;
  return (
    <Card>
      <div className="card-head">
        <h3 className="h3 row gap8">
          <Icon name="rocket" size={15} style={{ color: "hsl(var(--primary))" }} />
          Recent deployments
        </h3>
      </div>
      <div className="pad pt">
        <ul className="list">
          {data.map((d) => (
            <li key={d.id} className="dep">
              <span className="row gap8 mono muted xs">
                {d.status === "success" ? (
                  <Icon name="okCircle" size={14} style={{ color: "hsl(var(--success))" }} />
                ) : d.status === "cancelled" ? (
                  <Icon name="badCircle" size={14} />
                ) : d.status === "failed" ? (
                  <Icon name="badCircle" size={14} style={{ color: "hsl(var(--destructive))" }} />
                ) : (
                  <Icon name="loader" size={14} className="spin" style={{ color: "hsl(var(--info))" }} />
                )}
                {d.uuid ? d.uuid.slice(0, 8) : "—"}
              </span>
              <StatusBadge status={d.status} />
              <span className="row gap6 muted xs">
                <Icon name="clock" size={12} />
                {d.at ? relative(d.at) : ""}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

/* ------------------------------ app + routing ------------------------------ */
function parseHash() {
  const path = window.location.hash.replace(/^#/, "") || "/";
  const parts = path.split("/").filter(Boolean);
  if (parts[0] === "projects" && parts[1] && parts[2] === "new") return { name: "new", id: parts[1] };
  if (parts[0] === "projects" && parts[1]) return { name: "project", id: parts[1] };
  if (parts[0] === "resources" && parts[1]) return { name: "resource", id: parts[1] };
  if (parts[0] === "login") return { name: "login" };
  return { name: "dashboard" };
}

export default function App() {
  const [route, setRoute] = useState(parseHash);
  const [authed, setAuthed] = useState(hasSession);

  useEffect(() => {
    const onHash = () => {
      setRoute(parseHash());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  let view;
  if (!authed) {
    view = (
      <Login
        onLogin={() => {
          setAuthed(true);
          if (route.name === "login") go("/");
        }}
      />
    );
  } else {
    const page =
      route.name === "project" ? (
        <ProjectPage key={route.id} projectId={route.id} />
      ) : route.name === "new" ? (
        <NewResource key={route.id} projectId={route.id} />
      ) : route.name === "resource" ? (
        <ResourceDetail key={route.id} resourceId={route.id} />
      ) : (
        <Dashboard />
      );
    view = (
      <Layout
        onLogout={() => {
          api.logout();
          setAuthed(false);
          go("/login");
        }}
      >
        {page}
      </Layout>
    );
  }

  return (
    <>
      <style>{CSS}</style>
      {view}
    </>
  );
}

/* ------------------------------ styles (plain CSS) ------------------------------ */
const CSS = `
@import url("https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500&display=swap");
:root{
  --background:222 47% 6%; --foreground:210 40% 98%; --card:222 40% 9%;
  --primary:250 84% 67%; --secondary:222 30% 14%; --muted:222 28% 13%; --muted-foreground:215 20% 68%;
  --accent:250 60% 20%; --destructive:0 72% 56%; --success:142 71% 45%; --warning:38 92% 50%; --info:217 91% 60%;
  --border:222 25% 16%; --radius:12px;
  --brand-from:250 84% 67%; --brand-via:280 85% 65%; --brand-to:320 85% 62%;
  color-scheme: dark;
}
*{box-sizing:border-box;border-color:hsl(var(--border))}
html,body{margin:0}
body{
  font-family:Inter,ui-sans-serif,system-ui,sans-serif;background:hsl(var(--background));color:hsl(var(--foreground));
  -webkit-font-smoothing:antialiased;
}
a{color:inherit;text-decoration:none}
h1,h2,h3,p{margin:0}
button{font:inherit;color:inherit}
code,.mono{font-family:"JetBrains Mono",ui-monospace,Menlo,monospace}
::selection{background:hsl(var(--primary)/.35)}

.container{width:100%;max-width:1120px;margin:0 auto;padding:0 24px}
.shell{min-height:100vh;display:flex;flex-direction:column}
.main{flex:1;padding-top:32px;padding-bottom:32px}
.footer{padding-top:32px;padding-bottom:32px;text-align:center;font-size:12px;color:hsl(var(--muted-foreground)/.7)}
.topbar{position:sticky;top:0;z-index:40;border-bottom:1px solid hsl(var(--border)/.7);background:hsl(var(--card)/.6);backdrop-filter:blur(12px)}
.topbar-in{height:64px;display:flex;align-items:center;justify-content:space-between;gap:16px}

.row{display:flex;align-items:center}.col{display:flex;flex-direction:column}
.wrap{flex-wrap:wrap}.between{justify-content:space-between}.start{align-items:flex-start}.end{align-items:flex-end}
.gap6{gap:6px}.gap8{gap:8px}.gap10{gap:10px}.gap12{gap:12px}.gap16{gap:16px}.gap20{gap:20px}
.grow{flex:1;min-width:0}.minw0{min-width:0}.self-start{align-self:flex-start}.push-right{margin-left:auto}
.mb24{margin-bottom:24px}.mb32{margin-bottom:32px}
.grid{display:grid;gap:16px}.g1{grid-template-columns:minmax(0,1fr)}.g3{grid-template-columns:repeat(3,minmax(0,1fr))}.g2{grid-template-columns:repeat(2,minmax(0,1fr));align-items:start}
.narrow{max-width:760px;margin:0 auto}
.muted{color:hsl(var(--muted-foreground))}.faint{color:hsl(var(--muted-foreground)/.7)}
.small{font-size:14px}.xs{font-size:12px}.strong{font-weight:500}.center{text-align:center}
.trunc{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h1{font-size:30px;font-weight:700;letter-spacing:-.02em}.h1.sm{font-size:24px}.h1{overflow-wrap:anywhere}
.h2{font-size:20px;font-weight:600}.h3{font-size:14px;font-weight:600;letter-spacing:-.01em}
.err-text{margin-top:12px;font-size:14px;color:hsl(var(--destructive))}

.brand-gradient{background-image:linear-gradient(135deg,hsl(var(--brand-from)),hsl(var(--brand-via)),hsl(var(--brand-to)))}
.brand-text{background-image:linear-gradient(135deg,hsl(var(--brand-from)),hsl(var(--brand-via)),hsl(var(--brand-to)));-webkit-background-clip:text;background-clip:text;color:transparent}
.glass{background:hsl(var(--card)/.6);backdrop-filter:blur(12px)}

.logo{display:inline-flex;align-items:center;gap:10px}
.logo-mark{display:grid;place-items:center;border-radius:12px;box-shadow:0 0 0 1px hsl(var(--primary)/.25),0 8px 30px -8px hsl(var(--primary)/.45);transition:transform .3s}
.logo:hover .logo-mark{transform:scale(1.05)}
.logo-text{font-weight:700;letter-spacing:-.02em}
.user{display:flex;align-items:center;gap:10px}
.avatar{width:32px;height:32px;border-radius:50%;border:1px solid hsl(var(--border));background:hsl(var(--muted));display:grid;place-items:center;color:hsl(var(--muted-foreground))}
.user-text{display:flex;flex-direction:column;line-height:1.25}.user-name{font-size:14px;font-weight:500}
.signout{display:inline-flex;align-items:center;gap:6px;height:36px;padding:0 12px;font-size:14px;border-radius:8px;border:1px solid hsl(var(--border));background:transparent;color:hsl(var(--muted-foreground));cursor:pointer;transition:.2s}
.signout:hover{border-color:hsl(var(--destructive)/.4);background:hsl(var(--destructive)/.1);color:hsl(var(--destructive))}

.card{background:hsl(var(--card));border:1px solid hsl(var(--border));border-radius:var(--radius);box-shadow:0 1px 2px rgba(0,0,0,.25)}
.pad{padding:20px}.pt{padding-top:12px}.card-head{padding:20px 20px 12px}
.warn-border{border-color:hsl(var(--warning)/.3)}
.divider{border-top:1px solid hsl(var(--border)/.7);padding-top:16px}

.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;font-weight:500;border-radius:8px;cursor:pointer;user-select:none;transition:.2s;border:1px solid transparent;background:none}
.btn{white-space:nowrap}.btn:disabled,.mini:disabled{opacity:.45;cursor:not-allowed;pointer-events:none}
.btn:focus-visible,.input:focus-visible,.tab:focus-visible,.mini:focus-visible,.icon-btn:focus-visible,.signout:focus-visible,.back:focus-visible,.tile-link:focus-visible::after{outline:2px solid hsl(var(--primary));outline-offset:2px}
.btn-md{height:36px;padding:0 16px;font-size:14px}.btn-sm{height:32px;padding:0 12px;font-size:12px;gap:6px}
.btn-lg{height:44px;padding:0 24px;font-size:14px;border-radius:10px}.btn-icon{height:36px;width:36px;padding:0;border-radius:8px;flex:none}
.btn-primary{background:hsl(250 70% 60%);color:#fff}
.btn-primary:hover{background:hsl(250 70% 66%)}
.btn-outline{border-color:hsl(var(--border))}.btn-outline:hover{background:hsl(var(--accent)/.6);border-color:hsl(var(--primary)/.4)}
.btn-ghost:hover{background:hsl(var(--accent)/.6)}
.btn-destructive{background:hsl(var(--destructive)/.1);color:hsl(var(--destructive));border-color:hsl(var(--destructive)/.3)}
.btn-destructive:hover{background:hsl(var(--destructive)/.2)}

.field{display:flex;flex-direction:column;gap:6px}
.label{font-size:12px;font-weight:500;color:hsl(var(--muted-foreground))}.hint{font-size:12px;color:hsl(var(--muted-foreground)/.8)}
.input{height:36px;width:100%;padding:0 12px;font:inherit;font-size:14px;color:hsl(var(--foreground));background:hsl(var(--background)/.6);border:1px solid hsl(var(--border));border-radius:8px;transition:.2s}
.input::placeholder{color:hsl(var(--muted-foreground)/.7)}.input:hover{border-color:hsl(var(--muted-foreground)/.4)}.input:focus{border-color:hsl(var(--primary));outline:none;box-shadow:0 0 0 3px hsl(var(--primary)/.25)}
.input.mono{font-size:13px}
.check{display:flex;align-items:center;gap:8px;font-size:14px}.check input{flex:none;width:16px;height:16px;accent-color:hsl(var(--primary))}
.alert,.notice{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px;padding:10px 12px;overflow-wrap:anywhere;font-size:14px;border-radius:8px;border:1px solid hsl(var(--destructive)/.3);background:hsl(var(--destructive)/.1);color:hsl(var(--destructive))}

.notice{border:1px solid hsl(var(--info)/.3);background:hsl(var(--info)/.1)}

.badge{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;font-size:12px;font-weight:500;border-radius:999px;border:1px solid;white-space:nowrap;flex:none;text-transform:capitalize}
.badge-neutral{background:hsl(var(--muted));color:hsl(var(--muted-foreground));border-color:hsl(var(--border))}
.badge-success{background:hsl(var(--success)/.15);color:hsl(var(--success));border-color:hsl(var(--success)/.3)}
.badge-warning{background:hsl(var(--warning)/.15);color:hsl(var(--warning));border-color:hsl(var(--warning)/.3)}
.badge-danger{background:hsl(var(--destructive)/.15);color:hsl(var(--destructive));border-color:hsl(var(--destructive)/.3)}
.badge-info{background:hsl(var(--info)/.15);color:hsl(var(--info));border-color:hsl(var(--info)/.3)}
.dot{position:relative;display:inline-flex;width:6px;height:6px}
.core{position:relative;width:6px;height:6px;border-radius:50%;background:currentColor}
.ping{position:absolute;inset:0;border-radius:50%;background:currentColor;opacity:.6;animation:ping 1s cubic-bezier(0,0,.2,1) infinite}

.tile{position:relative;min-width:0;display:flex;flex-direction:column;gap:12px;padding:20px;border:1px solid hsl(var(--border));border-radius:var(--radius);background:hsl(var(--card));transition:.2s}
.tile:hover{border-color:hsl(var(--primary)/.5)}
.tile-link::after{content:"";position:absolute;inset:0;border-radius:var(--radius)}
.tile .mini,.tile .info-link{position:relative;z-index:1}
.tile>.row:first-child{gap:12px}
.tile:hover .chev{color:hsl(var(--primary))}
.tile-title{margin:0;font-size:16px;font-weight:600;line-height:1.35}
.tile-icon{width:40px;height:40px;border-radius:10px;display:grid;place-items:center;flex:none;background:hsl(var(--muted));transition:.2s}
.tile-icon.primary{background:hsl(var(--primary)/.15);color:hsl(var(--primary))}
.tile-icon.big{width:44px;height:44px;border-radius:12px}
.tile:hover .tile-icon:not(.primary){background:hsl(var(--primary)/.15);color:hsl(var(--primary))}
.tile-foot{display:flex;align-items:center;gap:8px;margin-top:auto;padding-top:12px;border-top:1px solid hsl(var(--border)/.7)}
.open-link{margin-left:auto;display:inline-flex;align-items:center;gap:4px}.tile:hover .open-link{color:hsl(var(--primary))}
.pill{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;border-radius:999px;background:hsl(var(--muted))}
.mini{display:inline-flex;align-items:center;gap:4px;padding:4px 10px;font-size:12px;border-radius:6px;border:1px solid hsl(var(--border));background:transparent;cursor:pointer;transition:.2s}
.mini:hover{border-color:hsl(var(--primary)/.4);background:hsl(var(--accent)/.6)}
.mini.danger{color:hsl(var(--destructive))}.mini.danger:hover{border-color:hsl(var(--destructive)/.4);background:hsl(var(--destructive)/.1)}
.info-link{color:hsl(var(--info))}.info-link:hover{text-decoration:underline}
.stat-icon{flex:none;width:44px;height:44px;border-radius:12px;display:grid;place-items:center;background:hsl(var(--primary)/.15);color:hsl(var(--primary))}
.stat-label{font-size:13px;font-weight:500;color:hsl(var(--muted-foreground))}
.stat-value{font-size:24px;font-weight:700;font-variant-numeric:tabular-nums}
.page-head{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-end;justify-content:space-between;margin-bottom:32px}
.back{display:inline-flex;align-items:center;gap:6px;font-size:14px;color:hsl(var(--muted-foreground));transition:.2s}.back:hover{color:hsl(var(--foreground))}

.empty{display:flex;flex-direction:column;align-items:center;gap:12px;padding:48px 24px;text-align:center;border:1px dashed hsl(var(--border));border-radius:10px;background:hsl(var(--card)/.4)}
.empty-icon{width:48px;height:48px;border-radius:12px;display:grid;place-items:center;background:hsl(var(--muted));color:hsl(var(--muted-foreground))}
.empty-title{font-size:14px;font-weight:500;margin-bottom:4px}
.shimmer{border-radius:8px;background:linear-gradient(90deg,hsl(var(--muted)),hsl(var(--muted)/.6),hsl(var(--muted)));background-size:200% 100%;animation:shimmer 1.4s infinite}

.tab{min-width:0;display:flex;align-items:center;gap:12px;padding:14px;text-align:left;border-radius:10px;border:1px solid hsl(var(--border));background:hsl(var(--card));cursor:pointer;transition:.2s}
.tab:hover{border-color:hsl(var(--primary)/.3);background:hsl(var(--accent)/.4)}
.tab.on{border-color:hsl(var(--primary));background:hsl(var(--primary)/.1)}
.tab-icon{flex:none;width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:hsl(var(--muted));color:hsl(var(--muted-foreground));transition:.2s}
.tab.on .tab-icon{color:#fff}.tab:hover .tab-icon:not(.brand-gradient){color:hsl(var(--primary))}
.tab-title{font-size:14px;font-weight:600}
.env-row{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr) auto;gap:8px}

.domain-link{max-width:100%;overflow-wrap:anywhere;display:inline-flex;align-items:center;gap:8px;align-self:flex-start;padding:8px 12px;font-size:14px;color:hsl(var(--info));border:1px solid hsl(var(--border));border-radius:6px;background:hsl(var(--muted)/.4);transition:.2s}
.domain-link:hover{border-color:hsl(var(--info)/.4);background:hsl(var(--info)/.1)}
.copy-row{display:grid;grid-template-columns:120px minmax(0,1fr) auto;align-items:center;gap:8px}
.copy-value{min-width:0;overflow-wrap:anywhere;padding:4px 8px;font-size:12px;border-radius:4px;background:hsl(var(--muted))}
.icon-btn{width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;border:1px solid hsl(var(--border));background:transparent;color:hsl(var(--muted-foreground));cursor:pointer;transition:.2s}
.icon-btn:hover{background:hsl(var(--accent)/.6);color:hsl(var(--foreground))}
.link-quiet{display:inline-flex;align-items:center;gap:4px;font-size:12px;background:none;border:0;cursor:pointer;color:hsl(var(--muted-foreground))}.link-quiet:hover{color:hsl(var(--foreground))}
.list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.dep{flex-wrap:wrap;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 12px;font-size:14px;border:1px solid hsl(var(--border));border-radius:6px;background:hsl(var(--muted)/.3)}

.login{position:relative;display:flex;flex-direction:column;min-height:100vh;overflow:hidden}
.glow{position:absolute;border-radius:50%;filter:blur(120px);pointer-events:none;z-index:-1}
.glow-a{top:-160px;right:0;width:640px;height:640px;background:hsl(var(--primary)/.2)}
.glow-b{bottom:-160px;left:-80px;width:512px;height:512px;background:rgba(217,70,239,.15)}
.login-wrap{flex:1;display:grid;grid-template-columns:1fr 1fr;gap:40px;align-items:center;width:100%;max-width:1024px;margin:0 auto;padding:48px 16px}
.login-left{display:flex;flex-direction:column;gap:32px}
.hero{font-size:48px;line-height:1.1;font-weight:700;letter-spacing:-.02em;margin-bottom:12px}
.hero-sub{max-width:448px;font-size:16px;line-height:1.5}
.chip{display:inline-flex;align-items:center;gap:8px;padding:6px 12px;font-size:12px;font-weight:500;color:hsl(var(--muted-foreground));border:1px solid hsl(var(--border));border-radius:999px;background:hsl(var(--card)/.6);backdrop-filter:blur(8px)}
.login-card{padding:32px}
.env-pick{margin-bottom:16px;max-width:240px}

.up{animation:fadeUp .45s cubic-bezier(.22,1,.36,1) both}.fade{animation:fadeIn .4s ease both}.spin{animation:spin 1s linear infinite}
@keyframes fadeIn{from{opacity:0}to{opacity:1}}
@keyframes fadeUp{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
@keyframes ping{75%,100%{transform:scale(2.2);opacity:0}}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.up,.fade,.spin,.ping,.shimmer{animation:none}}

@media (max-width:1023px){.login-wrap{grid-template-columns:minmax(0,1fr)}.g3{grid-template-columns:repeat(2,minmax(0,1fr))}.g2{grid-template-columns:minmax(0,1fr)}.login-wrap{max-width:480px}}
@media (max-width:639px){.g3{grid-template-columns:minmax(0,1fr)}.stats{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.stats .pad{flex-direction:column;align-items:flex-start;gap:8px;padding:12px}.stats .stat-icon{display:none}.stats .stat-label{font-size:12px}.tabs{gap:8px}.copy-row{grid-template-columns:minmax(0,1fr) auto}.copy-label{grid-column:1/-1}.env-row{grid-template-columns:minmax(0,1fr) auto}.env-row .input:nth-child(2){grid-row:2;grid-column:1}.env-row+.env-row{padding-top:12px;border-top:1px solid hsl(var(--border))}.login-left{gap:20px}.hide-sm{display:none}.hero{font-size:36px}.container{padding:0 16px}}
`;