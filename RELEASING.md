# Releasing

1. Update the version in **both** `pyproject.toml` and `server.json` (the top-level `version`
   and `packages[0].version`). A test checks that they match.
2. If an SDK released new examples, run `uv run python scripts/sync_examples.py` and commit the
   result.
3. Run the checks: `uv run ruff format --check . && uv run ruff check . && uv run mypy
   ezxlabs_mcp scripts tests && uv run pytest -q`.
4. Tag and push: `git tag vX.Y.Z && git push origin vX.Y.Z`.

The release workflow then creates the GitHub release with git-cliff notes, builds and checks the
wheel, publishes it to PyPI and finally publishes `server.json` to the MCP Registry.

## One-time setup

### PyPI

Configure a trusted publisher for `ezxlabs-mcp` at
<https://pypi.org/manage/account/publishing/> with this repository, the `release.yml` workflow
and the `pypi` environment.

### MCP Registry (`com.ezxlabs` namespace)

The namespace is verified with a DNS TXT record on `ezxlabs.com`:

```bash
# Generate an Ed25519 key pair; keep key.pem out of the repository.
openssl genpkey -algorithm Ed25519 -out key.pem

# Public key for the TXT record:
openssl pkey -in key.pem -pubout -outform DER | tail -c 32 | base64
# ezxlabs.com. IN TXT "v=MCPv1; k=ed25519; p=<PUBLIC_KEY>"

# Hex private key for the MCP_PRIVATE_KEY repository secret:
openssl pkey -in key.pem -noout -text | sed -n '/priv:/,/pub:/p' | sed '1d;$d' | tr -d ' :\n'
```

Until the `MCP_PRIVATE_KEY` secret exists, the registry job only prints a warning. The registry
checks package ownership through the `mcp-name: com.ezxlabs/ezxlabs-mcp` marker in
`README.md`, which PyPI shows as the project description.
