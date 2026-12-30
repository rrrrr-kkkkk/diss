# M10 release and security review

## Verified controls

- The local backend binds to loopback. Monitoring uses the existing authenticated API and request limits. Run lookup allows ID searches and returns selected fields instead of stored prompts, output, workspace titles, or file paths.
- Crash preview consent starts disabled. Export is an explicit local download and contains only the operation, HTTP status, app version and operating system.
- Quality runs use synthetic fixtures. They use the configured model, M8 model rules and budget checks. Provider usage is recorded, while benchmark payloads stay out of the attempt text.
- The release ZIP is an allowlisted source and build archive. It excludes local secrets, databases, caches and logs. The standard startup uses the existing database migration and loopback listener.
- Browser checks cover the Monitoring keyboard controls, a 390-pixel viewport, and serious or critical axe findings on Monitoring. The automated accessibility check covers the Monitoring screen.

## Dependency audit

The frontend production audit returned zero findings after updating React Router and Zod. The full development-tool audit still reported three findings in Vitest and its test dependencies. The follow-up Python audit reported 28 advisories across five remaining packages: LangChain Core, LangGraph, LangGraph Checkpoint, LangGraph SDK and orjson. FastAPI, Starlette, Python Dotenv, PyJWT and pytest were upgraded. The current Starlette, Python Dotenv, PyJWT and pytest pins had no findings in the follow-up scan.

The archive is ready for local evaluation. Resolve the remaining Python advisories and re-run the Windows checks before qualifying it as a security-cleared release. The first audit is a scan of pinned versions. It does not establish exploitability in Lumi's local configuration.

## Reproduce the audit

Run `npm --prefix client audit --omit=dev`. Install `pip-audit` in a separate audit environment, then run:

```powershell
python -m pip_audit -r server/requirements.txt -r server/constraints.txt --disable-pip --no-deps
```
