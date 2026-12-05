"use strict";

const fs = require("fs");
const path = require("path");
const db = require("./db");

// ============================================================
// ECLIPSE MAINTENANCE ENGINE
// ============================================================
//
// Modes:
//   monitor  = inspect only
//   clean    = safe temporary cleanup
//   repair   = deterministic repairs
//   optimize = source/data analysis + recommendations
//   full     = clean + repair + optimize
//
// SAFETY:
// - Never deletes permanent player/economy/RPG progression.
// - Never blindly rewrites source code.
// - Source optimization produces a report first.
// - Database cleanup is schema-aware.
// - Session cleanup ONLY uses explicit expires_at.
// - Every maintenance run is protected against overlap.
//
// ============================================================

const VERSION = "2.1.0";

const CLEANUP_INTERVAL_MS =
  24 * 60 * 60 * 1000;

const TEMP_FILE_MAX_AGE_MS =
  3 * 24 * 60 * 60 * 1000;

const INACTIVE_GC_DAYS =
  Number(process.env.GC_INACTIVE_DAYS || 30);

const GC_EXPENSIVE_FEATURE_DAYS =
  Number(
    process.env.GC_EXPENSIVE_FEATURE_DAYS || 60
  );

const GC_ARCHIVE_DAYS =
  Number(
    process.env.GC_ARCHIVE_DAYS || 90
  );

const SOURCE_MAX_FILE_SIZE =
  2 * 1024 * 1024;

const MAX_REPORT_ITEMS = 200;

let cleanupTimer = null;
let cleanupStartupTimer = null;
let maintenanceRunning = false;
let lastMaintenanceAt = 0;
let lastMaintenanceResult = null;

// Cached readiness for the GC activity table.
let gcActivityTableReady = false;
let gcActivityTablePromise = null;

const runtimeState = {
  startedAt: Date.now(),
  maintenanceRuns: 0,
};

// ============================================================
// COQUETTE ADMIN DISPLAY HELPERS
// ============================================================
//
// These functions ONLY format output.
// They do not perform maintenance themselves.
//
// ============================================================

function createCoquettePanel(
  title,
  lines = []
) {
  return [
    `╭────── 🎀  ${title}  🎀 ──────╮`,
    ...lines,
    "╰────── ♡ ୨୧ 🎀 ୨୧ ♡ ──────╯",
  ].join("\n");
}

function createCleanupMenu() {
  return createCoquettePanel(
    "CLEANUP",
    [
      "୨୧ status",
      "    ♡ !cleanup status",
      "୨୧ disk audit",
      "    ♡ !cleanup disk",
      "୨୧ maintenance",
      "    ♡ !cleanup run",
      "    ♡ !cleanup repair",
      "    ♡ !cleanup optimize",
      "    ♡ !cleanup full",
    ]
  );
}

function formatDuration(
  seconds
) {
  const value =
    Math.max(
      0,
      Number(seconds) || 0
    );

  if (value < 60) {
    return `${value}s`;
  }

  const minutes =
    Math.floor(
      value / 60
    );

  const remainingSeconds =
    value % 60;

  if (minutes < 60) {
    return `${minutes}m ${remainingSeconds}s`;
  }

  const hours =
    Math.floor(
      minutes / 60
    );

  const remainingMinutes =
    minutes % 60;

  return `${hours}h ${remainingMinutes}m`;
}

function formatCleanupStatus(
  status
) {
  if (!status) {
    return createCoquettePanel(
      "CLEANUP STATUS",
      [
        "♡ status unavailable",
      ]
    );
  }

  const running =
    Boolean(
      status.running
    );

  const scheduler =
    Boolean(
      status.schedulerActive
    );

  const lastRun =
    status.lastCleanupAt
      ? status.lastCleanupAt
      : "Never";

  const runtime =
    status.runtime || {};

  const memory =
    runtime.memory || {};

  const heapUsedMB =
    Math.round(
      Number(
        memory.heapUsed || 0
      ) /
        1024 /
        1024
    );

  const heapTotalMB =
    Math.round(
      Number(
        memory.heapTotal || 0
      ) /
        1024 /
        1024
    );

  return createCoquettePanel(
    "CLEANUP STATUS",
    [
      `୨୧ engine`,
      `    ♡ ECLIPSE Maintenance ${status.version || VERSION}`,

      `୨୧ maintenance`,
      `    ♡ ${running ? "🟡 RUNNING" : "🟢 READY"}`,

      `୨୧ scheduler`,
      `    ♡ ${scheduler ? "🟢 ACTIVE" : "⚪ INACTIVE"}`,

      `୨୧ uptime`,
      `    ♡ ${formatDuration(
        status.uptimeSeconds
      )}`,

      `୨୧ maintenance runs`,
      `    ♡ ${Number(
        runtime.maintenanceRuns || 0
      )}`,

      `୨୧ last run`,
      `    ♡ ${lastRun}`,

      `୨୧ memory`,
      `    ♡ ${heapUsedMB}MB / ${heapTotalMB}MB`,

      `୨୧ safety`,
      "    ♡ permanent progression protected",
      "    ♡ expired sessions only",
      "    ♡ source code never auto-rewritten",
    ]
  );
}

function formatCleanupReport(
  report
) {
  if (!report) {
    return createCoquettePanel(
      "CLEANUP",
      [
        "♡ no maintenance report available.",
      ]
    );
  }

  if (report.skipped) {
    return createCoquettePanel(
      "CLEANUP",
      [
        "୨୧ status",
        "    ♡ 🟡 maintenance already running",
      ]
    );
  }

  const cleaned =
    report.cleaned || {};

  const repaired =
    report.repaired || {};

  const integrity =
    report.integrity || {};

  const optimizer =
    report.optimizer || {};

  const gc =
    report.gc || {};

  const health =
    report.health || {};

  const database =
    health.database
      ? "🟢 ONLINE"
      : "🔴 OFFLINE";

  const errors =
    Array.isArray(
      report.errors
    )
      ? report.errors.length
      : 0;

  const stateRepairs =
    Array.isArray(
      repaired.stateFiles
    )
      ? repaired.stateFiles.length
      : 0;

  const optimizerFindings =
    Array.isArray(
      optimizer.findings
    )
      ? optimizer.findings.length
      : 0;

  const economyFindings =
    Array.isArray(
      integrity.economy
    )
      ? integrity.economy.length
      : 0;

  const rpgFindings =
    Array.isArray(
      integrity.rpg
    )
      ? integrity.rpg.length
      : 0;

  const gameFindings =
    Array.isArray(
      integrity.games
    )
      ? integrity.games.length
      : 0;

  const aiFindings =
    Array.isArray(
      integrity.ai
    )
      ? integrity.ai.length
      : 0;

  const stateFindings =
    Array.isArray(
      integrity.stateFiles
    )
      ? integrity.stateFiles.length
      : 0;

  const mode =
    String(
      report.mode || "clean"
    ).toUpperCase();

  return createCoquettePanel(
    `CLEANUP ${mode}`,
    [
      `୨୧ database`,
      `    ♡ ${database}`,

      `୨୧ cleanup`,
      `    ♡ temporary files: ${Number(
        cleaned.temporaryFiles || 0
      )}`,
      `    ♡ expired sessions: ${Number(
        cleaned.expiredSessions || 0
      )}`,

      `୨୧ repairs`,
      `    ♡ state files repaired: ${stateRepairs}`,

      `୨୧ integrity`,
      `    ♡ economy findings: ${economyFindings}`,
      `    ♡ RPG findings: ${rpgFindings}`,
      `    ♡ game findings: ${gameFindings}`,
      `    ♡ AI findings: ${aiFindings}`,
      `    ♡ state findings: ${stateFindings}`,

      `୨୧ GC`,
      `    ♡ inactive: ${Number(
        gc.markedInactive || 0
      )}`,
      `    ♡ expensive features disabled: ${Number(
        gc.expensiveFeaturesDisabled || 0
      )}`,
      `    ♡ archived: ${Number(
        gc.archived || 0
      )}`,

      `୨୧ optimizer`,
      `    ♡ findings: ${optimizerFindings}`,

      `୨୧ database maintenance`,
      `    ♡ ${report.databaseMaintenance && report.databaseMaintenance.ok ? "🟢 COMPLETE" : (report.databaseMaintenance ? "🔴 FAILED" : "⚪ NOT RUN")}`,

      `୨୧ duration`,
      `    ♡ ${Number(
        report.durationMs || 0
      )}ms`,

      `୨୧ errors`,
      `    ♡ ${errors}`,
    ]
  );
}

// ============================================================
// PERMANENT DATA PROTECTION
// ============================================================

const PROTECTED_TABLES = new Set([
  "users",
  "user_data",

  "rpg_players",
  "rpg_armies",
  "rpg_buildings",
  "rpg_properties",
  "rpg_kingdoms",

  "rpg_inventory",
  "rpg_equipment",
  "rpg_skills",
  "rpg_spells",

  "ai_memories",
  "ai_user_adaptation",

  "love_quests",
  "love_quest_progress",

  "balances",
  "economy",
]);

const PROTECTED_PATH_PARTS = [
  "node_modules",
  ".git",
  ".github",
  ".cache",
  ".config",
  "package-lock.json",
  "yarn.lock",
];

// ============================================================
// HELPERS
// ============================================================

function now() {
  return Date.now();
}

function daysAgo(days) {
  return now() -
    days * 24 * 60 * 60 * 1000;
}

function isSafeSourcePath(filePath) {
  const normalized =
    path.resolve(filePath);

  for (
    const blocked of PROTECTED_PATH_PARTS
  ) {
    if (
      normalized.includes(
        `${path.sep}${blocked}${path.sep}`
      ) ||
      normalized.endsWith(
        `${path.sep}${blocked}`
      ) ||
      path.basename(normalized) === blocked
    ) {
      return false;
    }
  }

  return true;
}

function fileExists(filePath) {
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function safeReadFile(filePath) {
  try {
    if (!isFile(filePath)) {
      return null;
    }

    const stats =
      fs.statSync(filePath);

    if (
      stats.size >
      SOURCE_MAX_FILE_SIZE
    ) {
      return null;
    }

    return fs.readFileSync(
      filePath,
      "utf8"
    );
  } catch {
    return null;
  }
}

// ============================================================
// DATABASE HELPERS
// ============================================================

async function tableExists(tableName) {
  try {
    const result =
      await db.query(
        `
        SELECT to_regclass($1) AS table_name
        `,
        [tableName]
      );

    return Boolean(
      result?.rows?.[0]?.table_name
    );
  } catch (error) {
    console.error(
      "[MAINTENANCE] tableExists failed:",
      tableName,
      error.message
    );

    return false;
  }
}

async function getTableColumns(tableName) {
  try {
    const result =
      await db.query(
        `
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = $1
        ORDER BY ordinal_position
        `,
        [tableName]
      );

    return result.rows.map(
      row => row.column_name
    );
  } catch {
    return [];
  }
}

// ============================================================
// TEMP FILE CLEANUP
// ============================================================

function cleanDirectory(
  directory,
  maxAgeMs
) {
  let removed = 0;

  try {
    if (!fileExists(directory)) {
      return 0;
    }

    const entries =
      fs.readdirSync(
        directory,
        {
          withFileTypes: true,
        }
      );

    for (
      const entry of entries
    ) {
      if (!entry.isFile()) {
        continue;
      }

      const filePath =
        path.join(
          directory,
          entry.name
        );

      if (
        !isSafeSourcePath(filePath)
      ) {
        continue;
      }

      try {
        const stats =
          fs.statSync(filePath);

        const age =
          now() -
          stats.mtime.getTime();

        if (
          age <= maxAgeMs
        ) {
          continue;
        }

        fs.unlinkSync(
          filePath
        );

        removed++;

        console.log(
          "[MAINTENANCE] Removed temporary file:",
          filePath
        );
      } catch (error) {
        console.error(
          "[MAINTENANCE] File cleanup failed:",
          filePath,
          error.message
        );
      }
    }
  } catch (error) {
    console.error(
      "[MAINTENANCE] Directory scan failed:",
      directory,
      error.message
    );
  }

  return removed;
}

function cleanupTemporaryFiles() {
  const directories = [
    path.join(
      __dirname,
      "tmp"
    ),

    path.join(
      __dirname,
      "temp"
    ),

    path.join(
      __dirname,
      "cache"
    ),

    path.join(
      __dirname,
      "logs"
    ),

    path.join(
      __dirname,
      "debug-logs"
    ),
  ];

  let removed = 0;

  for (
    const directory of directories
  ) {
    removed += cleanDirectory(
      directory,
      TEMP_FILE_MAX_AGE_MS
    );
  }

  return removed;
}

// ============================================================
// DISK AUDIT
// ============================================================
//
// Read-only filesystem inspection for Render/ephemeral storage.
// This deliberately does NOT delete anything.
//
// It focuses on OS temp storage and application-owned writable
// directories, while skipping source dependencies and VCS data.
// YouTube files are reported if present but are never modified.
//
// ============================================================

function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);

  if (value < 1024) {
    return `${value} B`;
  }

  const units = ["KB", "MB", "GB", "TB"];
  let size = value;
  let unit = -1;

  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }

  return `${size.toFixed(size >= 10 ? 1 : 2)} ${units[unit]}`;
}

function safeStatFs(directory) {
  try {
    if (typeof fs.statfsSync !== "function") {
      return null;
    }

    const stats = fs.statfsSync(directory);
    const blockSize = Number(stats.bsize || 0);
    const blocks = Number(stats.blocks || 0);
    const freeBlocks = Number(stats.bfree ?? stats.bavail ?? 0);

    if (!blockSize || !blocks) {
      return null;
    }

    const total = blockSize * blocks;
    const free = blockSize * freeBlocks;

    return {
      total,
      free,
      used: Math.max(0, total - free),
      usedPercent:
        total > 0
          ? ((total - free) / total) * 100
          : 0,
    };
  } catch {
    return null;
  }
}

function collectFilesRecursive(rootDirectory, options = {}) {
  const maxFiles =
    Math.max(1, Number(options.maxFiles || 2000));

  const maxDepth =
    Math.max(0, Number(options.maxDepth ?? 4));

  const skipNames = new Set(
    options.skipNames || [
      "node_modules",
      ".git",
      ".github",
    ]
  );

  const files = [];
  const stack = [
    {
      directory: rootDirectory,
      depth: 0,
    },
  ];

  while (stack.length && files.length < maxFiles) {
    const current = stack.pop();

    let entries;
    try {
      entries = fs.readdirSync(current.directory, {
        withFileTypes: true,
      });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (files.length >= maxFiles) {
        break;
      }

      if (skipNames.has(entry.name)) {
        continue;
      }

      const filePath = path.join(
        current.directory,
        entry.name
      );

      if (entry.isDirectory()) {
        if (current.depth < maxDepth) {
          stack.push({
            directory: filePath,
            depth: current.depth + 1,
          });
        }
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      try {
        const stats = fs.statSync(filePath);
        files.push({
          path: filePath,
          size: Number(stats.size || 0),
          mtimeMs: Number(stats.mtimeMs || 0),
        });
      } catch {}
    }
  }

  return files;
}

function getDiskAudit() {
  const appRoot = __dirname;
  const tempRoot =
    typeof os.tmpdir === "function"
      ? os.tmpdir()
      : "/tmp";

  const filesystem =
    safeStatFs(tempRoot) ||
    safeStatFs(appRoot);

  const roots = [
    {
      name: "OS temp",
      path: tempRoot,
      maxDepth: 5,
    },
    {
      name: "app writable files",
      path: appRoot,
      maxDepth: 3,
    },
  ];

  const allFiles = [];
  const seen = new Set();

  for (const root of roots) {
    for (const file of collectFilesRecursive(root.path, {
      maxFiles: 3000,
      maxDepth: root.maxDepth,
    })) {
      const normalized = path.resolve(file.path);

      if (seen.has(normalized)) {
        continue;
      }

      seen.add(normalized);
      allFiles.push(file);
    }
  }

  allFiles.sort((a, b) => b.size - a.size);

  const tempFiles = allFiles.filter((file) => {
    const normalized = path.resolve(file.path);
    const temp = path.resolve(tempRoot);
    return (
      normalized === temp ||
      normalized.startsWith(temp + path.sep)
    );
  });

  const appFiles = allFiles.filter((file) => {
    const normalized = path.resolve(file.path);
    const app = path.resolve(appRoot);
    return (
      normalized === app ||
      normalized.startsWith(app + path.sep)
    );
  });

  const writableFiles = allFiles.slice(0, 20);

  return {
    generatedAt: new Date().toISOString(),
    filesystem,
    tempRoot,
    appRoot,
    scanned: {
      files: allFiles.length,
      tempFiles: tempFiles.length,
      appFiles: appFiles.length,
    },
    largestTempFiles: tempFiles.slice(0, 15),
    largestAppFiles: appFiles.slice(0, 15),
    largestFiles: writableFiles,
  };
}

function formatDiskAudit(report) {
  if (!report) {
    return createCoquettePanel(
      "DISK AUDIT",
      ["♡ audit unavailable"]
    );
  }

  const fsStats = report.filesystem || {};
  const lines = [
    "୨୧ filesystem",
    `    ♡ used: ${formatBytes(fsStats.used)} / ${formatBytes(fsStats.total)}`,
    `    ♡ free: ${formatBytes(fsStats.free)}`,
    `    ♡ usage: ${Number(fsStats.usedPercent || 0).toFixed(1)}%`,
    "",
    "୨୧ scan",
    `    ♡ OS temp files: ${Number(report.scanned?.tempFiles || 0)}`,
    `    ♡ app files: ${Number(report.scanned?.appFiles || 0)}`,
    `    ♡ temp root: ${report.tempRoot}`,
    "",
    "୨୧ largest files",
  ];

  const largest = Array.isArray(report.largestFiles)
    ? report.largestFiles
    : [];

  if (!largest.length) {
    lines.push("    ♡ none found");
  } else {
    for (const file of largest.slice(0, 10)) {
      lines.push(
        `    ♡ ${formatBytes(file.size)} · ${path.relative(process.cwd(), file.path) || file.path}`
      );
    }
  }

  lines.push(
    "",
    "୨୧ safety",
    "    ♡ READ-ONLY — nothing was deleted",
    "    ♡ YouTube files are not modified",
    "",
    `    ♡ generated: ${report.generatedAt}`
  );

  return createCoquettePanel("DISK AUDIT", lines);
}

// ============================================================
// RUNTIME STATE INSPECTION
// ============================================================

function inspectRuntime() {
  const memory =
    process.memoryUsage();

  return {
    uptimeSeconds:
      Math.floor(
        process.uptime()
      ),

    memory: {
      rss: memory.rss,
      heapUsed: memory.heapUsed,
      heapTotal: memory.heapTotal,
      external: memory.external,
    },

    maintenanceRuns:
      runtimeState.maintenanceRuns,
  };
}

// ============================================================
// DATABASE INTEGRITY
// ============================================================

async function checkNegativeBalances() {
  const findings = [];

  const exists =
    await tableExists("users");

  if (!exists) {
    return findings;
  }

  const columns =
    await getTableColumns("users");

  if (
    !columns.includes("balance") &&
    !columns.includes("bank")
  ) {
    return findings;
  }

  try {
    const conditions = [];

    if (
      columns.includes("balance")
    ) {
      conditions.push(
        "COALESCE(balance, 0) < 0"
      );
    }

    if (
      columns.includes("bank")
    ) {
      conditions.push(
        "COALESCE(bank, 0) < 0"
      );
    }

    if (
      !conditions.length
    ) {
      return findings;
    }

    const result =
      await db.query(
        `
        SELECT COUNT(*)::int AS count
        FROM users
        WHERE ${conditions.join(" OR ")}
        `
      );

    const count =
      Number(
        result.rows?.[0]?.count || 0
      );

    if (count > 0) {
      findings.push({
        type: "negative_balances",
        count,
        severity: "high",
      });
    }
  } catch (error) {
    findings.push({
      type:
        "negative_balance_check_failed",
      error: error.message,
      severity: "warning",
    });
  }

  return findings;
}

// ============================================================
// RPG INTEGRITY
// ============================================================

async function checkRPGIntegrity() {
  const findings = [];

  if (
    await tableExists(
      "rpg_players"
    )
  ) {
    const columns =
      await getTableColumns(
        "rpg_players"
      );

    if (
      columns.includes("level")
    ) {
      try {
        const result =
          await db.query(
            `
            SELECT COUNT(*)::int AS count
            FROM rpg_players
            WHERE level IS NULL
               OR level < 1
            `
          );

        const count =
          Number(
            result.rows?.[0]?.count || 0
          );

        if (count) {
          findings.push({
            type:
              "invalid_rpg_levels",
            count,
            severity: "medium",
          });
        }
      } catch (error) {
        findings.push({
          type:
            "rpg_level_check_failed",
          error: error.message,
          severity: "warning",
        });
      }
    }
  }

  if (
    await tableExists(
      "rpg_inventory"
    )
  ) {
    const columns =
      await getTableColumns(
        "rpg_inventory"
      );

    if (
      columns.includes("quantity")
    ) {
      try {
        const result =
          await db.query(
            `
            SELECT COUNT(*)::int AS count
            FROM rpg_inventory
            WHERE quantity IS NULL
               OR quantity <= 0
            `
          );

        const count =
          Number(
            result.rows?.[0]?.count || 0
          );

        if (count) {
          findings.push({
            type:
              "invalid_inventory_quantity",
            count,
            severity: "medium",
          });
        }
      } catch (error) {
        findings.push({
          type:
            "inventory_check_failed",
          error: error.message,
          severity: "warning",
        });
      }
    }
  }

  return findings;
}

// ============================================================
// GAME INTEGRITY
// ============================================================

async function checkGameIntegrity() {
  const findings = [];

  const gameTables = [
    "game_sessions",
    "active_games",
    "trivia_sessions",
    "riddle_sessions",
    "blackjack_sessions",
  ];

  for (
    const table of gameTables
  ) {
    if (
      !await tableExists(table)
    ) {
      continue;
    }

    const columns =
      await getTableColumns(table);

    if (
      !columns.includes("status")
    ) {
      continue;
    }

    try {
      const result =
        await db.query(
          `
          SELECT COUNT(*)::int AS count
          FROM ${table}
          WHERE status = 'active'
          `
        );

      const count =
        Number(
          result.rows?.[0]?.count || 0
        );

      if (count > 0) {
        findings.push({
          type:
            "active_game_records",
          table,
          count,
          severity: "info",
        });
      }
    } catch (error) {
      findings.push({
        type:
          "game_integrity_check_failed",
        table,
        error: error.message,
        severity: "warning",
      });
    }
  }

  return findings;
}

// ============================================================
// AI INTEGRITY
// ============================================================

async function checkAIIntegrity() {
  const findings = [];

  if (
    await tableExists(
      "ai_conversations"
    )
  ) {
    const columns =
      await getTableColumns(
        "ai_conversations"
      );

    if (
      columns.includes("updated_at")
    ) {
      try {
        const result =
          await db.query(
            `
            SELECT COUNT(*)::int AS count
            FROM ai_conversations
            WHERE updated_at < $1
            `,
            [daysAgo(90)]
          );

        const count =
          Number(
            result.rows?.[0]?.count || 0
          );

        if (count) {
          findings.push({
            type:
              "old_ai_conversations",
            count,
            severity: "info",
          });
        }
      } catch (error) {
        findings.push({
          type:
            "ai_integrity_check_failed",
          error: error.message,
          severity: "warning",
        });
      }
    }
  }

  return findings;
}

// ============================================================
// SESSION CLEANUP
// ============================================================

const SESSION_TABLES = [
  {
    table:
      "rpg_combat_sessions",

    statuses: [
      "active",
      "running",
    ],
  },

  {
    table:
      "rpg_dungeon_sessions",

    statuses: [
      "active",
      "running",
    ],
  },

  {
    table:
      "rpg_hunt_sessions",

    statuses: [
      "active",
      "running",
    ],
  },

  {
    table:
      "game_sessions",

    statuses: [
      "active",
      "running",
    ],
  },

  {
    table:
      "trivia_sessions",

    statuses: [
      "active",
      "running",
    ],
  },

  {
    table:
      "riddle_sessions",

    statuses: [
      "active",
      "running",
    ],
  },

  {
    table:
      "blackjack_sessions",

    statuses: [
      "active",
      "running",
    ],
  },
];

async function cleanupSessionTable(
  rule
) {
  const {
    table,
    statuses,
  } = rule;

  if (
    PROTECTED_TABLES.has(table)
  ) {
    return 0;
  }

  if (
    !await tableExists(table)
  ) {
    return 0;
  }

  const columns =
    await getTableColumns(
      table
    );

  if (
    !columns.includes(
      "expires_at"
    )
  ) {
    console.log(
      `[MAINTENANCE] Skipping ${table}: no expires_at column.`
    );

    return 0;
  }

  let statusCondition = "";

  if (
    columns.includes("status") &&
    Array.isArray(statuses) &&
    statuses.length
  ) {
    const escaped =
      statuses
        .map(
          status =>
            `'${String(status).replace(
              /'/g,
              "''"
            )}'`
        )
        .join(",");

    statusCondition =
      `AND status IN (${escaped})`;
  }

  try {
    const result =
      await db.query(
        `
        DELETE FROM ${table}
        WHERE expires_at IS NOT NULL
          AND expires_at < NOW()
        ${statusCondition}
        `
      );

    const removed =
      Number(
        result.rowCount || 0
      );

    if (removed > 0) {
      console.log(
        `[MAINTENANCE] Removed ${removed} expired session(s) from ${table}.`
      );
    }

    return removed;
  } catch (error) {
    console.error(
      `[MAINTENANCE] ${table} cleanup failed:`,
      error.message
    );

    return 0;
  }
}

async function cleanupExpiredSessions() {
  let removed = 0;

  for (
    const rule of SESSION_TABLES
  ) {
    removed +=
      await cleanupSessionTable(
        rule
      );
  }

  return removed;
}

// ============================================================
// TRIVIA / RIDDLE STATE VALIDATION
// ============================================================

function getStateFiles() {
  return [
    {
      name:
        "riddle-state.json",

      path:
        path.join(
          __dirname,
          "data",
          "riddle-state.json"
        ),
    },

    {
      name:
        "trivia-state.json",

      path:
        path.join(
          __dirname,
          "data",
          "trivia-state.json"
        ),
    },
  ];
}

function validateStateJSON(
  filePath
) {
  const result = {
    file: filePath,
    exists: false,
    valid: false,
    repaired: false,
  };

  if (
    !fileExists(filePath)
  ) {
    return result;
  }

  result.exists = true;

  try {
    const raw =
      fs.readFileSync(
        filePath,
        "utf8"
      );

    JSON.parse(raw);

    result.valid = true;
  } catch (error) {
    result.error =
      error.message;
  }

  return result;
}

// ============================================================
// STATE BACKUP
// ============================================================

function backupCorruptState(
  filePath
) {
  try {
    if (
      !isFile(filePath)
    ) {
      return null;
    }

    const timestamp =
      new Date()
        .toISOString()
        .replace(
          /[:.]/g,
          "-"
        );

    const backupPath =
      `${filePath}.corrupt-${timestamp}.bak`;

    fs.copyFileSync(
      filePath,
      backupPath
    );

    console.log(
      "[MAINTENANCE] Backed up corrupt state:",
      backupPath
    );

    return backupPath;
  } catch (error) {
    console.error(
      "[MAINTENANCE] State backup failed:",
      filePath,
      error.message
    );

    return null;
  }
}

function repairStateJSON(
  filePath,
  fallback = {}
) {
  try {
    fs.mkdirSync(
      path.dirname(filePath),
      {
        recursive: true,
      }
    );

    fs.writeFileSync(
      filePath,
      JSON.stringify(
        fallback,
        null,
        2
      ),
      "utf8"
    );

    return true;
  } catch (error) {
    console.error(
      "[MAINTENANCE] State repair failed:",
      filePath,
      error.message
    );

    return false;
  }
}

function checkGameStateFiles() {
  const findings = [];

  for (
    const state of getStateFiles()
  ) {
    const result =
      validateStateJSON(
        state.path
      );

    if (
      result.exists &&
      !result.valid
    ) {
      findings.push({
        type:
          "invalid_state_json",

        name:
          state.name,

        path:
          state.path,

        error:
          result.error,

        severity:
          "medium",
      });
    }
  }

  return findings;
}

function repairGameStateFiles() {
  const repaired = [];

  for (
    const state of getStateFiles()
  ) {
    const result =
      validateStateJSON(
        state.path
      );

    if (
      !result.exists ||
      result.valid
    ) {
      continue;
    }

    const backup =
      backupCorruptState(
        state.path
      );

    const repairedSuccessfully =
      repairStateJSON(
        state.path,
        {}
      );

    if (
      repairedSuccessfully
    ) {
      repaired.push({
        name:
          state.name,

        backup:
          backup || null,
      });
    }
  }

  return repaired;
}

// ============================================================
// SOURCE CODE OPTIMIZER
// ============================================================

const SOURCE_EXTENSIONS =
  new Set([
    ".js",
    ".cjs",
    ".mjs",
  ]);

const SOURCE_IGNORE_DIRS =
  new Set([
    "node_modules",
    ".git",
    ".cache",
    ".config",
    "coverage",
    "dist",
    "build",
  ]);

function collectSourceFiles(
  directory,
  output = []
) {
  let entries;

  try {
    entries =
      fs.readdirSync(
        directory,
        {
          withFileTypes:
            true,
        }
      );
  } catch {
    return output;
  }

  for (
    const entry of entries
  ) {
    if (
      SOURCE_IGNORE_DIRS.has(
        entry.name
      )
    ) {
      continue;
    }

    const fullPath =
      path.join(
        directory,
        entry.name
      );

    if (
      entry.isDirectory()
    ) {
      collectSourceFiles(
        fullPath,
        output
      );

      continue;
    }

    if (
      !entry.isFile()
    ) {
      continue;
    }

    if (
      SOURCE_EXTENSIONS.has(
        path.extname(
          entry.name
        ).toLowerCase()
      )
    ) {
      output.push(
        fullPath
      );
    }
  }

  return output;
}

function stripCommentsForAnalysis(
  source
) {
  return source
    .replace(
      /\/\*[\s\S]*?\*\//g,
      ""
    )
    .replace(
      /(^|[^:])\/\/.*$/gm,
      "$1"
    );
}

function findUnusedImports(
  filePath,
  source
) {
  const findings = [];

  const clean =
    stripCommentsForAnalysis(
      source
    );

  const imports = [];

  const requireRegex =
    /(?:const|let|var)\s+(.+?)\s*=\s*require\(\s*["'](.+?)["']\s*\)/g;

  let match;

  while (
    (match =
      requireRegex.exec(
        clean
      ))
  ) {
    imports.push({
      declaration:
        match[1],

      module:
        match[2],

      index:
        match.index,
    });
  }

  for (
    const item of imports
  ) {
    const names =
      item.declaration
        .replace(
          /[{}\[\]]/g,
          ""
        )
        .split(",")
        .map(
          value =>
            value
              .trim()
              .split(
                /\s+as\s+/i
              )[0]
              .trim()
        )
        .filter(Boolean);

    for (
      const name of names
    ) {
      if (
        !/^[A-Za-z_$][\w$]*$/.test(
          name
        )
      ) {
        continue;
      }

      const occurrences =
        clean.match(
          new RegExp(
            `\\b${name}\\b`,
            "g"
          )
        ) || [];

      if (
        occurrences.length <= 1
      ) {
        findings.push({
          type:
            "possible_unused_import",

          file:
            filePath,

          name,

          module:
            item.module,

          severity:
            "low",
        });
      }
    }
  }

  return findings;
}

function findUnusedFunctions(
  filePath,
  source
) {
  const findings = [];

  const clean =
    stripCommentsForAnalysis(
      source
    );

  const functionRegex =
    /(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g;

  let match;

  while (
    (match =
      functionRegex.exec(
        clean
      ))
  ) {
    const name =
      match[1];

    const occurrences =
      clean.match(
        new RegExp(
          `\\b${name}\\b`,
          "g"
        )
      ) || [];

    if (
      occurrences.length <= 1
    ) {
      findings.push({
        type:
          "possible_unused_function",

        file:
          filePath,

        name,

        severity:
          "low",
      });
    }
  }

  return findings;
}

function findDuplicateConstants(
  filePath,
  source
) {
  const findings = [];

  const clean =
    stripCommentsForAnalysis(
      source
    );

  const declarations =
    new Map();

  const regex =
    /(?:const|let|var)\s+([A-Z][A-Z0-9_]+)\s*=/g;

  let match;

  while (
    (match =
      regex.exec(clean))
  ) {
    const name =
      match[1];

    if (
      declarations.has(name)
    ) {
      findings.push({
        type:
          "possible_duplicate_constant",

        file:
          filePath,

        name,

        severity:
          "low",
      });
    } else {
      declarations.set(
        name,
        true
      );
    }
  }

  return findings;
}

function analyzeSourceCode() {
  const findings = [];

  const files =
    collectSourceFiles(
      __dirname
    );

  for (
    const filePath of files
  ) {
    if (
      findings.length >=
      MAX_REPORT_ITEMS
    ) {
      break;
    }

    if (
      !isSafeSourcePath(
        filePath
      )
    ) {
      continue;
    }

    const source =
      safeReadFile(
        filePath
      );

    if (
      source === null
    ) {
      continue;
    }

    findings.push(
      ...findUnusedImports(
        filePath,
        source
      )
    );

    if (
      findings.length >=
      MAX_REPORT_ITEMS
    ) {
      break;
    }

    findings.push(
      ...findUnusedFunctions(
        filePath,
        source
      )
    );

    if (
      findings.length >=
      MAX_REPORT_ITEMS
    ) {
      break;
    }

    findings.push(
      ...findDuplicateConstants(
        filePath,
        source
      )
    );
  }

  return findings.slice(
    0,
    MAX_REPORT_ITEMS
  );
}

// ============================================================
// GC ACTIVITY TRACKING
// ============================================================

async function ensureGCActivityTable() {
  if (
    gcActivityTableReady
  ) {
    return true;
  }

  if (
    gcActivityTablePromise
  ) {
    return gcActivityTablePromise;
  }

  gcActivityTablePromise =
    (async () => {
      try {
        await db.query(`
          CREATE TABLE IF NOT EXISTS bot_gc_activity (
            thread_id TEXT PRIMARY KEY,
            first_seen_at BIGINT NOT NULL,
            last_active_at BIGINT NOT NULL,
            inactive_since BIGINT,
            status TEXT NOT NULL DEFAULT 'active',
            expensive_features_disabled BOOLEAN NOT NULL DEFAULT FALSE,
            archived_at BIGINT,
            updated_at BIGINT NOT NULL
          )
        `);

        gcActivityTableReady =
          true;

        return true;
      } catch (error) {
        console.error(
          "[MAINTENANCE] Could not ensure GC activity table:",
          error.message
        );

        return false;
      } finally {
        gcActivityTablePromise =
          null;
      }
    })();

  return gcActivityTablePromise;
}

async function updateGCActivity(
  threadID
) {
  if (!threadID) {
    return;
  }

  const ready =
    await ensureGCActivityTable();

  if (!ready) {
    return;
  }

  const timestamp =
    now();

  try {
    await db.query(
      `
      INSERT INTO bot_gc_activity (
        thread_id,
        first_seen_at,
        last_active_at,
        inactive_since,
        status,
        expensive_features_disabled,
        archived_at,
        updated_at
      )
      VALUES (
        $1,
        $2,
        $2,
        NULL,
        'active',
        FALSE,
        NULL,
        $2
      )
      ON CONFLICT (thread_id)
      DO UPDATE SET
        last_active_at =
          EXCLUDED.last_active_at,

        inactive_since =
          NULL,

        status =
          'active',

        expensive_features_disabled =
          FALSE,

        archived_at =
          NULL,

        updated_at =
          EXCLUDED.updated_at
      `,
      [
        String(threadID),
        timestamp,
      ]
    );
  } catch (error) {
    console.error(
      "[MAINTENANCE] GC activity update failed:",
      error.message
    );
  }
}

async function processInactiveGCs() {
  const result = {
    markedInactive: 0,
    expensiveFeaturesDisabled: 0,
    archived: 0,
  };

  const ready =
    await ensureGCActivityTable();

  if (!ready) {
    return result;
  }

  const inactiveCutoff =
    daysAgo(
      INACTIVE_GC_DAYS
    );

  const expensiveCutoff =
    daysAgo(
      GC_EXPENSIVE_FEATURE_DAYS
    );

  const archiveCutoff =
    daysAgo(
      GC_ARCHIVE_DAYS
    );

  try {
    const inactive =
      await db.query(
        `
        UPDATE bot_gc_activity
        SET
          status = 'inactive',

          inactive_since =
            COALESCE(
              inactive_since,
              $1
            ),

          updated_at = $2
        WHERE last_active_at < $1
          AND status = 'active'
        `,
        [
          inactiveCutoff,
          now(),
        ]
      );

    result.markedInactive =
      Number(
        inactive.rowCount || 0
      );

    const expensive =
      await db.query(
        `
        UPDATE bot_gc_activity
        SET
          expensive_features_disabled =
            TRUE,

          updated_at = $1
        WHERE last_active_at < $2
          AND expensive_features_disabled =
            FALSE
        `,
        [
          now(),
          expensiveCutoff,
        ]
      );

    result.expensiveFeaturesDisabled =
      Number(
        expensive.rowCount || 0
      );

    const archived =
      await db.query(
        `
        UPDATE bot_gc_activity
        SET
          status = 'archived',

          archived_at =
            COALESCE(
              archived_at,
              $1
            ),

          updated_at = $1
        WHERE last_active_at < $2
          AND status != 'archived'
        `,
        [
          now(),
          archiveCutoff,
        ]
      );

    result.archived =
      Number(
        archived.rowCount || 0
      );
  } catch (error) {
    console.error(
      "[MAINTENANCE] GC activity processing failed:",
      error.message
    );
  }

  return result;
}


// ============================================================
// RETENTION / STORAGE MAINTENANCE 3.0
// ============================================================

const RETENTION_POLICIES = [
  { names: ["game_history", "games_history"], days: 90, label: "game history" },
  { names: ["exam_attempts", "exam_history"], days: 180, label: "exam history" },
  { names: ["debate_history", "debate_sessions"], days: 180, label: "debate history" },
  { names: ["investigation_history", "investigations_history"], days: 180, label: "investigation history" },
  { names: ["economy_transactions", "economy_history", "balance_history"], days: 365, label: "economy history" },
  { names: ["ai_conversations", "ai_messages"], days: 90, label: "AI history" },
  { names: ["simulation_events", "simulation_event_history"], days: 90, label: "simulation minor history" },
  { names: ["simulation_history"], days: 180, label: "simulation history" },
];

const RETENTION_TIME_COLUMNS = [
  "created_at", "occurred_at", "timestamp", "logged_at", "completed_at", "ended_at", "updated_at"
];

const RETENTION_BATCH_SIZE = 500;

function quoteIdentifier(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

async function resolveRetentionTable(names) {
  for (const name of names) {
    if (PROTECTED_TABLES.has(name)) continue;
    if (await tableExists(name)) return name;
  }
  return null;
}

async function resolveRetentionColumn(tableName) {
  const columns = await getTableColumns(tableName);
  const lower = new Map(columns.map(c => [String(c).toLowerCase(), c]));
  for (const candidate of RETENTION_TIME_COLUMNS) {
    if (lower.has(candidate)) return lower.get(candidate);
  }
  return null;
}

async function countRetentionRows(tableName, columnName, cutoff) {
  const sql = `SELECT COUNT(*)::bigint AS count FROM ${quoteIdentifier(tableName)} WHERE ${quoteIdentifier(columnName)} < $1`;
  const result = await db.query(sql, [new Date(cutoff)]);
  return Number(result.rows[0]?.count || 0);
}

async function deleteRetentionRows(tableName, columnName, cutoff) {
  let total = 0;
  while (true) {
    const sql = `DELETE FROM ${quoteIdentifier(tableName)} WHERE ctid IN (SELECT ctid FROM ${quoteIdentifier(tableName)} WHERE ${quoteIdentifier(columnName)} < $1 LIMIT ${RETENTION_BATCH_SIZE})`;
    const result = await db.query(sql, [new Date(cutoff)]);
    const count = Number(result.rowCount || 0);
    total += count;
    if (count < RETENTION_BATCH_SIZE) break;
  }
  return total;
}

async function cleanupRetentionHistory({ dryRun = false } = {}) {
  const result = {
    dryRun,
    tables: [],
    rowsEligible: 0,
    rowsDeleted: 0,
    skipped: 0,
    errors: [],
  };

  for (const policy of RETENTION_POLICIES) {
    try {
      const tableName = await resolveRetentionTable(policy.names);
      if (!tableName) {
        result.skipped++;
        continue;
      }

      const columnName = await resolveRetentionColumn(tableName);
      if (!columnName) {
        result.skipped++;
        result.tables.push({ table: tableName, label: policy.label, skipped: true, reason: "no safe timestamp column" });
        continue;
      }

      const cutoff = Date.now() - policy.days * 24 * 60 * 60 * 1000;
      const eligible = await countRetentionRows(tableName, columnName, cutoff);
      let deleted = 0;

      if (!dryRun && eligible > 0) {
        deleted = await deleteRetentionRows(tableName, columnName, cutoff);
      }

      result.rowsEligible += eligible;
      result.rowsDeleted += deleted;
      result.tables.push({
        table: tableName,
        label: policy.label,
        retentionDays: policy.days,
        timestampColumn: columnName,
        cutoff: new Date(cutoff).toISOString(),
        eligible,
        deleted,
      });
    } catch (error) {
      result.errors.push(`${policy.label}: ${error.message}`);
    }
  }

  return result;
}

async function getDatabaseStorageReport() {
  try {
    const result = await db.query(`
      SELECT
        COALESCE(SUM(pg_total_relation_size(c.oid)), 0)::bigint AS total_bytes,
        COUNT(*)::int AS table_count
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'm')
        AND n.nspname = 'public'
    `);

    const largest = await db.query(`
      SELECT
        c.relname AS table_name,
        pg_total_relation_size(c.oid)::bigint AS total_bytes
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'm')
        AND n.nspname = 'public'
      ORDER BY pg_total_relation_size(c.oid) DESC
      LIMIT 15
    `);

    return {
      totalBytes: Number(result.rows[0]?.total_bytes || 0),
      tableCount: Number(result.rows[0]?.table_count || 0),
      largestTables: largest.rows.map(row => ({
        table: row.table_name,
        bytes: Number(row.total_bytes || 0),
      })),
    };
  } catch (error) {
    return { error: error.message, totalBytes: 0, tableCount: 0, largestTables: [] };
  }
}

// ============================================================
// DATABASE MAINTENANCE
// ============================================================

async function databaseMaintenance() {
  try {
    const before = await getDatabaseStorageReport();
    const retention = await cleanupRetentionHistory({ dryRun: false });

    await db.query("ANALYZE");

    const after = await getDatabaseStorageReport();

    return {
      ok: true,
      storageBefore: before,
      retention,
      storageAfter: after,
    };
  } catch (error) {
    console.error(
      "[MAINTENANCE] Database maintenance failed:",
      error.message
    );

    return {
      ok: false,
      error: error.message,
    };
  }
}

// ============================================================
// HEALTH CHECK
// ============================================================

async function healthCheck() {
  const result = {
    database: false,

    requiredTables: {},

    sourceDirectory: false,

    memory:
      inspectRuntime(),
  };

  try {
    await db.query(
      "SELECT 1"
    );

    result.database =
      true;
  } catch {
    result.database =
      false;
  }

  const importantTables = [
    "users",
    "rpg_players",
    "rpg_armies",
    "rpg_buildings",
    "ai_conversations",
    "ai_messages",
  ];

  for (
    const table of importantTables
  ) {
    result.requiredTables[
      table
    ] =
      await tableExists(
        table
      );
  }

  result.sourceDirectory =
    fileExists(
      __dirname
    );

  return result;
}

// ============================================================
// MAINTENANCE REPORT
// ============================================================

function createReport() {
  return {
    version:
      VERSION,

    startedAt:
      new Date().toISOString(),

    mode:
      null,

    cleaned: {
      temporaryFiles:
        0,

      expiredSessions:
        0,

      retention:
        null,
    },

    repaired: {
      stateFiles:
        [],
    },

    integrity: {
      economy:
        [],

      rpg:
        [],

      games:
        [],

      ai:
        [],

      stateFiles:
        [],
    },

    optimizer: {
      findings:
        [],
    },

    gc: {
      markedInactive:
        0,

      expensiveFeaturesDisabled:
        0,

      archived:
        0,
    },

    health:
      null,

    databaseMaintenance:
      false,

    storage:
      null,

    durationMs:
      0,

    errors:
      [],
  };
}

// ============================================================
// RUN MAINTENANCE
// ============================================================

const VALID_MODES =
  new Set([
    "monitor",
    "clean",
    "repair",
    "optimize",
    "full",
  ]);

async function runCleanup(
  options = {}
) {
  if (
    maintenanceRunning
  ) {
    return {
      skipped:
        true,

      reason:
        "maintenance already running",
    };
  }

  const requestedMode =
    String(
      options.mode || "clean"
    ).toLowerCase();

  const mode =
    VALID_MODES.has(
      requestedMode
    )
      ? requestedMode
      : "clean";

  maintenanceRunning =
    true;

  const startedAt =
    now();

  runtimeState.maintenanceRuns++;

  const report =
    createReport();

  report.mode =
    mode;

  console.log(
    "========================================"
  );

  console.log(
    `[MAINTENANCE] ECLIPSE ${VERSION}`
  );

  console.log(
    `[MAINTENANCE] MODE: ${mode.toUpperCase()}`
  );

  console.log(
    "========================================"
  );

  try {
    // --------------------------------------------------------
    // HEALTH
    // --------------------------------------------------------

    report.health =
      await healthCheck();

    // --------------------------------------------------------
    // INTEGRITY CHECKS
    // --------------------------------------------------------

    report.integrity.economy =
      await checkNegativeBalances();

    report.integrity.rpg =
      await checkRPGIntegrity();

    report.integrity.games =
      await checkGameIntegrity();

    report.integrity.ai =
      await checkAIIntegrity();

    report.integrity.stateFiles =
      checkGameStateFiles();

    // --------------------------------------------------------
    // CLEAN
    // --------------------------------------------------------

    if (
      mode === "clean" ||
      mode === "repair" ||
      mode === "optimize" ||
      mode === "full"
    ) {
      report.cleaned
        .temporaryFiles =
        cleanupTemporaryFiles();

      report.cleaned
        .expiredSessions =
        await cleanupExpiredSessions();

      report.gc =
        await processInactiveGCs();
    }

    // --------------------------------------------------------
    // REPAIR
    // --------------------------------------------------------

    if (
      mode === "repair" ||
      mode === "full"
    ) {
      report.repaired
        .stateFiles =
        repairGameStateFiles();
    }

    // --------------------------------------------------------
    // OPTIMIZE
    // --------------------------------------------------------

    if (
      mode === "optimize" ||
      mode === "full"
    ) {
      report.optimizer
        .findings =
        analyzeSourceCode();
    }

    // --------------------------------------------------------
    // DATABASE / RETENTION / STORAGE
    // --------------------------------------------------------

    report.storage = await getDatabaseStorageReport();

    if (mode === "monitor") {
      report.cleaned.retention =
        await cleanupRetentionHistory({ dryRun: true });
    }

    if (mode !== "monitor") {
      report.databaseMaintenance =
        await databaseMaintenance();

      if (report.databaseMaintenance && report.databaseMaintenance.retention) {
        report.cleaned.retention = report.databaseMaintenance.retention;
      }

      report.storage =
        report.databaseMaintenance.storageAfter ||
        report.storage;
    }

    report.durationMs =
      now() -
      startedAt;

    lastMaintenanceAt =
      now();

    lastMaintenanceResult =
      report;

    console.log(
      "[MAINTENANCE] Complete:",
      JSON.stringify(
        {
          mode,

          files:
            report.cleaned
              .temporaryFiles,

          sessions:
            report.cleaned
              .expiredSessions,

          repairs:
            report.repaired
              .stateFiles.length,

          optimizerFindings:
            report.optimizer
              .findings.length,

          gc:
            report.gc,

          durationMs:
            report.durationMs,
        },
        null,
        2
      )
    );

    return report;
  } catch (error) {
    console.error(
      "[MAINTENANCE] Fatal maintenance error:",
      error
    );

    report.errors.push(
      error.message
    );

    report.durationMs =
      now() -
      startedAt;

    lastMaintenanceAt =
      now();

    lastMaintenanceResult =
      report;

    return report;
  } finally {
    maintenanceRunning =
      false;
  }
}

// ============================================================
// MODE HELPERS
// ============================================================

async function previewCleanup() {
  return runCleanup({
    mode:
      "monitor",
  });
}

async function repairCleanup() {
  return runCleanup({
    mode:
      "repair",
  });
}

async function optimizeCleanup() {
  return runCleanup({
    mode:
      "optimize",
  });
}

async function fullMaintenance() {
  return runCleanup({
    mode:
      "full",
  });
}

// ============================================================
// SCHEDULER
// ============================================================

function startCleanupScheduler() {
  if (
    cleanupTimer
  ) {
    return;
  }

  console.log(
    "[MAINTENANCE] Scheduler started."
  );

  cleanupStartupTimer = setTimeout(
    () => {
      cleanupStartupTimer = null;
      runCleanup({
        mode:
          "clean",
      }).catch(
        error => {
          console.error(
            "[MAINTENANCE] Startup maintenance failed:",
            error
          );
        }
      );
    },
    30 * 1000
  );

  if (typeof cleanupStartupTimer.unref === "function") {
    cleanupStartupTimer.unref();
  }

  cleanupTimer =
    setInterval(
      () => {
        runCleanup({
          mode:
            "clean",
        }).catch(
          error => {
            console.error(
              "[MAINTENANCE] Scheduled maintenance failed:",
              error
            );
          }
        );
      },
      CLEANUP_INTERVAL_MS
    );

  if (
    typeof cleanupTimer.unref ===
    "function"
  ) {
    cleanupTimer.unref();
  }
}

function stopCleanupScheduler() {
  if (cleanupStartupTimer) {
    clearTimeout(cleanupStartupTimer);
    cleanupStartupTimer = null;
  }

  if (!cleanupTimer) {
    return;
  }

  clearInterval(cleanupTimer);

  cleanupTimer = null;

  console.log(
    "[MAINTENANCE] Scheduler stopped."
  );
}

// ============================================================
// GC ACTIVITY API
// ============================================================

async function registerGCActivity(
  threadID
) {
  return updateGCActivity(
    threadID
  );
}

async function getGCStatus() {
  const ready =
    await ensureGCActivityTable();

  if (!ready) {
    return {
      total: 0,
      active: 0,
      inactive: 0,
      featuresDisabled: 0,
      archived: 0,
    };
  }

  try {
    const result =
      await db.query(`
        SELECT
          COUNT(*)::int AS total,

          COUNT(*) FILTER (
            WHERE status = 'active'
          )::int AS active,

          COUNT(*) FILTER (
            WHERE status = 'inactive'
          )::int AS inactive,

          COUNT(*) FILTER (
            WHERE expensive_features_disabled = TRUE
          )::int AS features_disabled,

          COUNT(*) FILTER (
            WHERE archived_at IS NOT NULL
          )::int AS archived

        FROM bot_gc_activity
      `);

    const row =
      result.rows?.[0] || {};

    return {
      total:
        Number(row.total || 0),

      active:
        Number(row.active || 0),

      inactive:
        Number(row.inactive || 0),

      featuresDisabled:
        Number(
          row.features_disabled || 0
        ),

      archived:
        Number(
          row.archived || 0
        ),
    };
  } catch (error) {
    console.error(
      "[MAINTENANCE] GC status failed:",
      error.message
    );

    return {
      total: 0,
      active: 0,
      inactive: 0,
      featuresDisabled: 0,
      archived: 0,
    };
  }
}

// ============================================================
// STATUS
// ============================================================

function getCleanupStatus() {
  return {
    version:
      VERSION,

    running:
      maintenanceRunning,

    schedulerActive:
      Boolean(
        cleanupTimer
      ),

    lastCleanupAt:
      lastMaintenanceAt
        ? new Date(
            lastMaintenanceAt
          ).toISOString()
        : null,

    lastResult:
      lastMaintenanceResult,

    uptimeSeconds:
      Math.floor(
        process.uptime()
      ),

    runtime:
      inspectRuntime(),

    configuration: {
      cleanupIntervalMs:
        CLEANUP_INTERVAL_MS,

      tempFileMaxAgeMs:
        TEMP_FILE_MAX_AGE_MS,

      inactiveGCDays:
        INACTIVE_GC_DAYS,

      expensiveFeatureDays:
        GC_EXPENSIVE_FEATURE_DAYS,

      archiveDays:
        GC_ARCHIVE_DAYS,
    },
  };
}

// ============================================================
// EXPORTS
// ============================================================

module.exports = {
  VERSION,

  // Maintenance engine
  runCleanup,

  previewCleanup,

  repairCleanup,

  optimizeCleanup,

  fullMaintenance,

  // Scheduler
  startCleanupScheduler,

  stopCleanupScheduler,

  // Status
  getCleanupStatus,
  getDiskAudit,
  formatDiskAudit,

  healthCheck,

  // GC
  registerGCActivity,

  getGCStatus,

  // Admin display helpers
  createCleanupMenu,

  formatCleanupStatus,

  formatCleanupReport,
};
