Each browser sign-in has an attempt: `IntegrationsView.signingIn` names it, and `inf:integrations:add` takes the window's own as `attempt` beside `signIn`.
`inf:integrations:sign-in-cancel` and `inf:integrations:sign-in-page` take an optional part, `{ attempt }`, which acts only on that attempt: a refilled MCP form ends its own server's attempt, never one another window or a retry started since.
A view's `ThisMac` says `signInAttempts` when its home lists this change.
An older home refuses a request with the parts as malformed, so a window whose home does not list this change sends none and lets a replaced form's attempt go on; a request without them acts on the waiting sign-in as before.
A newer home leaves the attempt out of `signingIn` in replies and pushes for a view that does not list this change, which reads `signingIn` strictly.
