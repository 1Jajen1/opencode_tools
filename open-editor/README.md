# Open editor (OpenCode plugin)

Opens the current location's directory in an external editor from inside the
TUI: press **Ctrl+P** and pick **Open directory in editor**, run
`/editor-open`, or press whatever key you pass as `bind`.

OpenCode's built-in commands don't do this. `prompt.editor` (`<leader>e`, or
`/editor`) opens the *composer text* in `$EDITOR`, `session.export` dumps the
transcript, and ACP (`opencode acp`) hands the entire agent to the editor rather
than just launching it on the repo. This plugin registers a palette, slash, and
keyboard command that spawns the editor and returns immediately.

The editor is spawned detached with no shell and piped through
`stdio: "ignore"`, so a terminal editor does not fight the TUI for the screen
and nothing the editor prints lands in the session. The directory is passed as a
single argument, so paths with spaces are fine.

## Install

Clone the repo somewhere stable, then link the `open-editor` directory into the
global plugin directory. On Linux and macOS:

```sh
git clone git@github.com:1Jajen1/opencode_tools.git ~/workspace/opencode_tools
ln -s ~/workspace/opencode_tools/open-editor ~/.config/opencode/plugins/open-editor
```

On Windows a symlink needs Developer Mode or an admin shell, so use a directory
junction instead:

```powershell
cmd /c mklink /J "%USERPROFILE%\.config\opencode\plugins\open-editor" "%USERPROFILE%\opencode_tools\open-editor"
```

A TUI-only plugin is discovered from the global plugin directory without any
config entry. To load it from elsewhere, point `cli.json` at the directory:

```json
{
  "plugins": ["~/opencode_tools/open-editor"]
}
```

| Option   | Default                     | Meaning                                       |
| -------- | --------------------------- | --------------------------------------------- |
| `editor` | `$VISUAL`, `$EDITOR`, `code` | Command to launch.                           |
| `args`   | `[]`                        | Extra arguments placed before the directory.  |
| `bind`   | none                        | Keybind for the command, e.g. `alt+e`.        |

Pass options through the object form in `cli.json`:

```json
{
  "plugins": [
    {
      "package": "~/opencode_tools/open-editor",
      "options": { "editor": "code-insiders", "bind": "alt+e" }
    }
  ]
}
```

`bind` accepts the same syntax as `cli.json` keybinds, including `<leader>`
chords. The default is no binding, so the command starts out palette-only.

## Behavior

- The directory comes from the session's location, so running it in a worktree
  opens the worktree, not the main checkout.
- VS Code returns immediately unless the window is reused; that is fine here
  because nothing waits on the process.
- A launch failure (editor binary missing) shows an error toast instead of
  failing silently.
