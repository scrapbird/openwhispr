# Context plugins

A context plugin is a program you install that OpenWhispr runs when you start
dictating into an app it names. It prints words for that dictation's
transcription hints and dictionary, and optionally an instruction for cleanup.
For example, a plugin for your terminal can return the file names and
identifiers of the project in the focused pane, so "use audio recording dot js"
comes out as `useAudioRecording.js`.

OpenWhispr knows apps, not terminals: it tells a plugin which app you are
dictating into and nothing else. Anything app-specific (asking tmux or herdr
which pane is focused, reaching another host over SSH, reading an agent's
session or a `.whisperwords` file) is the plugin's job.

## Install

1. Settings > Tone & Style > Context plugins > **Open plugins folder**
   (`<userData>/context-plugins/`).
2. Copy the plugin's folder there. The folder's name must equal its `id`.
3. Select **Reload** and switch the plugin on. New plugins start off.

## `plugin.json`

```json
{
  "id": "word-list",
  "name": "Word list",
  "description": "Adds the words in words.txt while you dictate into a terminal.",
  "match": ["ghostty", "com.mitchellh.ghostty"],
  "command": ["./run"],
  "permissions": ["windowTitle"]
}
```

- `match` (1-10 terms): the apps it runs for, matched as whole words against the
  app's name, bundle id, program or window class (the same matching as App
  instructions). Never against the window title.
- `command`: the program and its arguments, run without a shell from the plugin's
  folder. A path (`./run`, `bin/run`) must stay inside the folder; a bare name
  (`node`, `python3`) is found on `PATH`.
- `permissions`: `windowTitle` is the only one. Without it the plugin never sees
  the window title.

## Protocol (version 1)

OpenWhispr writes one JSON object to stdin and closes it:

```json
{
  "protocol": 1,
  "app": { "name": "Ghostty", "id": "com.mitchellh.ghostty", "pid": 4242 },
  "platform": "linux",
  "language": "en",
  "windowTitle": "openwhispr · Claude Code [hd:shed:w8:p1]"
}
```

`windowTitle` is there only with the permission; `pid` and the names may be
`null`. The plugin prints one JSON object to stdout and exits 0:

```json
{
  "words": ["useAudioRecording", "feat/context-plugins"],
  "instruction": "Format file paths as code.",
  "replyingTo": "Tests pass. Shall I release the herdr pane?"
}
```

Every field is optional. `replyingTo` is the message the user is answering, for
example an AI agent's last reply in the focused pane. Cleanup gets it last in its
prompt, fenced, with a rule to use it only to spell words the user repeats from
it, so "yes release the pain" comes out as "Yes, release the pane." It never
answers or copies from it. Anything else (another exit code, invalid JSON, more
than 64 KB) counts as no result.

## Limits and timing

- Plugins start at the hotkey press, in parallel, and are killed (with anything
  they started) 3 seconds later.
- Nothing waits for them. Each step of the dictation uses the words that have
  arrived when it runs: streaming transcription when it starts, batch
  transcription when you stop, cleanup when it begins. A fast plugin (under
  about 250 ms) reaches all of them.
- At most 50 words per dictation across plugins, each at most 50 characters;
  instructions at most 1,000 characters; `replyingTo` at most 1,500 characters
  (a longer one keeps its end), and only the first plugin's counts.
- Words go after your own dictionary and your team's shared words, are quoted to
  cleanup models as spelling hints rather than instructions, and are never saved.
- OpenWhispr Cloud gets the words as dictionary hints unless **Send context words
  to OpenWhispr Cloud** is off. Instructions and `replyingTo` only go to cleanup
  with your own API key, a local model or a LAN server.
- The environment holds only `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, the
  locale, `TMPDIR`, `TERM`, `SSH_AUTH_SOCK`, the `XDG_*` folders, `DISPLAY`,
  `WAYLAND_DISPLAY` and `OPENWHISPR_CONTEXT_PLUGIN` (the timeout in ms), never
  the app's API keys.
- OpenWhispr logs each run's outcome, duration and word count, never the words,
  the window title, the message replied to or the output.

## Examples

- [word-list/](word-list/): returns the lines of `words.txt`.
