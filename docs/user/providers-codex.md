# Codex

T3 Code runs OpenAI's Codex CLI on your environment and uses the CLI's own sign-in.

## Set up Codex

Click **Set up** on the Welcome page or open **Settings → Providers → Add provider → Codex**. Choose **Managed** to connect a ChatGPT account, or **Existing CLI** to use a Codex installation on the selected environment. You can switch modes in the provider's **Setup** section without losing custom CLI settings.

- **Same computer**: OpenAI's sign-in page opens in your browser. Sign in with your ChatGPT account and T3 Code updates.
- **Another device**: T3 Code shows a code. Open the link, enter the code, and sign in. The first time, turn on device code sign-in in your ChatGPT security settings.
- **API key**: Pick **API key** as the sign-in method and paste your key.
- **Your own login**: You can also run `codex login` on the environment's machine. To use a custom binary or `CODEX_HOME`, add a Codex instance with **Configure manually**. See [provider setup](./install.md#providers).

If provider status checks time out on a slower machine, set `T3CODE_CODEX_PROBE_TIMEOUT_MS=60000` in the server environment and restart. See [Provider check timeouts](./install.md#provider-check-timeouts).

## Use multiple accounts

Choose an **Account profile** for each additional account. Existing instances keep their paths.

- **Shared sessions** (default for new accounts): each account signs in separately but shares settings and sessions. For the CLI, T3 Code suggests a shadow home under `~/.codex-t3/`.
- **Private profile**: separate settings, login and sessions. You may need to sign in again. This profile cannot resume another profile's native Codex session.
- **CLI default** (Existing CLI only): use the environment's default CLI sign-in and settings.

To use an account you already signed into elsewhere, choose **Configure manually** and enter its shadow home. For example:

```bash
mkdir -p ~/.codex_personal
CODEX_HOME=~/.codex_personal codex login
```

| Instance       | CODEX_HOME path | Shadow home path    |
| -------------- | --------------- | ------------------- |
| Codex Work     | `~/.codex`      | _(leave empty)_     |
| Codex Personal | `~/.codex`      | `~/.codex_personal` |

![Settings → Providers with a Codex instance selected; its CODEX_HOME path and Shadow home path fields are highlighted](./images/provider-instance-card.webp)

- To share sessions, use the same **CODEX_HOME path**. Keep the shadow directory fresh—don't copy your full Codex home into it.
- The shadow account needs file-based credential storage (`auth.json`); see [OpenAI's credential storage guide](https://learn.chatgpt.com/docs/auth#credential-storage).
- Use a separate **CODEX_HOME path** (no shadow home) if you want completely isolated sessions.

To switch accounts mid-thread, pick another compatible Codex instance sharing the same **CODEX_HOME path** from the model picker.

## Connect a ChatGPT account

Open **Settings → Providers → Add provider → Codex**, select **Managed**, then click **Sign in to Codex**. Give the account a name and sign in with ChatGPT. No CLI path is required.

- Manage shared usage and credits through **Manage usage** in T3 Code.
- **Remote sign-in**: If sign-in doesn't return automatically, paste the full `localhost` redirect URL into the sign-in panel.
- **Speed options**: Fast and Ultrafast speeds are not available on this connection. Use the Codex CLI sign-in for them.
- **Use existing CLI** on the connection's settings switches it to the Codex CLI.
- Disconnecting stops running threads while preserving history.

## Features and options

- **Image generation**: Supported when your Codex version, model, and account allow it. If disabled in Codex config, add `-c features.image_generation=true` to the instance's **Launch arguments** (applies to new sessions).
- **Async questions**: Codex can ask a question while continuing to work; answer in the question panel (steers the active turn or starts a new one) or dismiss it without sending.
- **App access approvals**: Respond to external app access requests directly in chat (one-time, session, or permanent depending on the tool).
- **MCP OAuth sign-in**: Click **Sign in** on the thread notice, approve in your browser, and paste the final redirect URL into **Finish sign-in** (requires provider management permission).
- **Daybreak**: Models with cyber access programs show a **Cyber Access** option (`Standard` or `Daybreak`, initialized from `daybreak = true` in `config.toml`).
- **Usage limits**: Limit stops display the exhausted window, reset time, and (on workspace plans) whether credits or spend limits need adjustment.
- **Feedback to OpenAI**: Send `/feedback <description>` in an existing Codex thread to upload conversation and Codex logs to OpenAI.

## OpenAI Chrome extension

Using your signed-in Chrome profile via [OpenAI's Chrome extension](https://learn.chatgpt.com/docs/chrome-extension) requires a browser connection for the Codex thread. For remote environments, forward the remote page's port or use a reachable URL—T3 Code's built-in preview browser uses its own separate session.
