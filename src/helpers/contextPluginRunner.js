// Dictation context plugins, main-process side: lists the plugin folders under
// userData/context-plugins and runs the enabled ones matching the dictation
// target. The format (manifest, stdin, stdout, limits) lives in the pure
// src/utils/contextPlugins.js; this file only touches the disk and processes.
//
// A plugin is local code the user installed, so it runs with the user's rights,
// but it gets only what the protocol hands it: no API keys (the environment is
// rebuilt from a short allowlist), and the window title only with its
// `windowTitle` permission. Words, titles and stdout are never logged.

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const {
  CONTEXT_PLUGIN_LIMITS,
  parseContextPluginManifest,
  contextPluginMatches,
  buildContextPluginInput,
  parseContextPluginOutput,
  mergeContextPluginResults,
} = require("../utils/contextPlugins.js");

const MANIFEST = "plugin.json";

// What a plugin needs to find its tools and reach other hosts (ssh-agent),
// and nothing the app loaded into its own environment (API keys).
const ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "TERM",
  "SSH_AUTH_SOCK",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "DISPLAY",
  "WAYLAND_DISPLAY",
];

function pluginEnv(source = process.env) {
  const env = { OPENWHISPR_CONTEXT_PLUGIN: String(CONTEXT_PLUGIN_LIMITS.timeoutMs) };
  for (const key of ENV_ALLOWLIST) {
    if (typeof source[key] === "string") env[key] = source[key];
  }
  return env;
}

const isInside = (dir, file) => {
  const relative = path.relative(dir, file);
  return !!relative && !relative.startsWith("..") && !path.isAbsolute(relative);
};

class ContextPluginRunner {
  /**
   * @param {{ rootDir: string, logger?: { debug: Function, warn?: Function },
   *   platform?: string, spawnImpl?: typeof spawn, env?: NodeJS.ProcessEnv,
   *   timeoutMs?: number }} options
   */
  constructor({
    rootDir,
    logger = null,
    platform = process.platform,
    spawnImpl = spawn,
    env,
    timeoutMs = CONTEXT_PLUGIN_LIMITS.timeoutMs,
  }) {
    this.rootDir = rootDir;
    this.timeoutMs = timeoutMs;
    this.logger = logger;
    this.platform = platform;
    this.spawnImpl = spawnImpl;
    this.env = env;
    // The last outcome per plugin, for Settings ("timed out"); outcomes only.
    this.lastOutcomes = new Map();
  }

  /**
   * Every plugin folder: valid ones with their manifest, broken ones with the
   * error code. Read from disk on each call, so there is no cache to reload.
   * @returns {Promise<{ id: string, plugin?: object, error?: { code: string, detail?: string },
   *   lastOutcome?: string }[]>}
   */
  async list() {
    let entries;
    try {
      entries = await fs.promises.readdir(this.rootDir, { withFileTypes: true });
    } catch {
      return [];
    }
    // A plugin folder may be a symlink (dotfiles link theirs in); one that
    // doesn't lead to a directory isn't a plugin.
    const isFolder = async (entry) => {
      if (entry.name.startsWith(".")) return false;
      if (entry.isDirectory()) return true;
      if (!entry.isSymbolicLink()) return false;
      const stat = await fs.promises.stat(path.join(this.rootDir, entry.name)).catch(() => null);
      return !!stat?.isDirectory();
    };
    const checked = await Promise.all(entries.map(async (entry) => [entry, await isFolder(entry)]));
    const folders = checked
      .filter(([, folder]) => folder)
      .map(([entry]) => entry.name)
      .sort()
      .slice(0, CONTEXT_PLUGIN_LIMITS.plugins);
    return Promise.all(folders.map((folder) => this._read(folder)));
  }

  async _read(folder) {
    const lastOutcome = this.lastOutcomes.get(folder);
    const base = lastOutcome ? { id: folder, lastOutcome } : { id: folder };
    let text;
    try {
      const file = path.join(this.rootDir, folder, MANIFEST);
      const stat = await fs.promises.stat(file);
      if (stat.size > CONTEXT_PLUGIN_LIMITS.manifestBytes) {
        return { ...base, error: { code: "manifest_too_large" } };
      }
      text = await fs.promises.readFile(file, "utf8");
    } catch {
      return { ...base, error: { code: "manifest_missing" } };
    }
    const parsed = parseContextPluginManifest(text, folder);
    return parsed.ok ? { ...base, plugin: parsed.plugin } : { ...base, error: parsed.error };
  }

  /**
   * Runs the enabled plugins whose `match` names the target app, in parallel,
   * and merges what they print (in enabled order). Never rejects; a plugin
   * that fails adds nothing.
   * @param {string[]} enabledIds
   * @param {object} context the dictation target (appSignature, app, windowTitle)
   * @param {{ getPid?: () => Promise<number|string|null>, language?: string|null }} options
   * @returns {Promise<{ words: string[], instruction: string | null, replyingTo: string | null, ran: number }>}
   */
  async run(enabledIds, context, { getPid, language } = {}) {
    const empty = { words: [], instruction: null, replyingTo: null, ran: 0 };
    if (!Array.isArray(enabledIds) || enabledIds.length === 0 || !context) return empty;
    const listed = await this.list();
    const plugins = enabledIds
      .map((id) => listed.find((entry) => entry.id === id)?.plugin)
      .filter((plugin) => plugin && contextPluginMatches(plugin, context));
    if (plugins.length === 0) return empty;

    const pid = getPid ? await Promise.resolve(getPid()).catch(() => null) : null;
    const results = await Promise.all(
      plugins.map((plugin) =>
        this._runOne(
          plugin,
          buildContextPluginInput(
            plugin,
            { ...context, pid },
            { platform: this.platform, language }
          )
        )
      )
    );
    return { ...mergeContextPluginResults(results), ran: plugins.length };
  }

  async _resolveProgram(plugin) {
    const program = plugin.command[0];
    if (!program.includes("/") && !program.includes("\\")) return program;
    const dir = await fs.promises.realpath(path.join(this.rootDir, plugin.id));
    const file = await fs.promises.realpath(path.resolve(dir, program));
    if (!isInside(dir, file))
      throw Object.assign(new Error("outside"), { code: "command_outside" });
    return file;
  }

  async _runOne(plugin, input) {
    const started = Date.now();
    const finish = (outcome, result = null) => {
      this.lastOutcomes.set(plugin.id, outcome);
      this.logger?.debug?.("Context plugin finished", {
        plugin: plugin.id,
        outcome,
        ms: Date.now() - started,
        words: result?.words?.length ?? 0,
        hasInstruction: !!result?.instruction,
        hasReplyingTo: !!result?.replyingTo,
      });
      return result;
    };

    let program;
    try {
      program = await this._resolveProgram(plugin);
    } catch (error) {
      return finish(error?.code === "command_outside" ? "command_outside" : "command_missing");
    }

    return new Promise((resolve) => {
      let child;
      try {
        child = this.spawnImpl(program, plugin.command.slice(1), {
          cwd: path.join(this.rootDir, plugin.id),
          env: pluginEnv(this.env),
          stdio: ["pipe", "pipe", "ignore"],
          // Its own process group, so a timeout also ends what it started (ssh).
          detached: this.platform !== "win32",
          windowsHide: true,
        });
      } catch {
        resolve(finish("spawn_failed"));
        return;
      }

      let settled = false;
      let stdout = "";
      let bytes = 0;
      const settle = (outcome, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(finish(outcome, result));
      };
      const kill = () => {
        try {
          if (this.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {
            // Already gone.
          }
        }
      };
      const timer = setTimeout(() => {
        kill();
        settle("timeout");
      }, this.timeoutMs);

      child.on("error", () => settle("spawn_failed"));
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > CONTEXT_PLUGIN_LIMITS.stdoutBytes) {
          kill();
          settle("output_too_large");
          return;
        }
        stdout += chunk;
      });
      child.on("close", (code) => {
        if (code !== 0) return settle("exit_failed");
        const result = parseContextPluginOutput(stdout);
        settle(result ? "ok" : "output_invalid", result);
      });
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify(input));
    });
  }
}

module.exports = { ContextPluginRunner, pluginEnv };
