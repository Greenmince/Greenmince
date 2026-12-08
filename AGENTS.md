# Greenmince Development Guidelines

## Project overview and scope

Greenmince is a local fresh-food ordering and delivery platform. The planned applications are a backend, a Customer frontend, and an Admin frontend. Backend development is the current scope. Do not implement future phases or frontend work unless explicitly requested.

## Backend technology standards

- Use Node.js, Express.js, MongoDB with Mongoose, and JavaScript with ES modules.
- Use Zod for request and environment validation.
- Use Vitest and Supertest for automated tests.
- Use ESLint and Prettier for code quality.
- Do not introduce TypeScript or replace the existing technology stack without explicit approval.

## Architecture

Use a modular monolith organized by business feature. Add only files needed for the requested behavior; do not create empty files or unnecessary abstraction layers.

Business modules may contain `module.routes.js`, `module.controller.js`, `module.service.js`, `module.validation.js`, and, when needed, `module.repository.js`.

- Routes define endpoints and middleware execution.
- Controllers handle HTTP requests and responses and remain lightweight.
- Services contain business logic.
- Validation files define Zod schemas.
- Keep Mongoose models and indexes in the existing centralized models folder.
- Keep shared middleware in `src/middleware`, integrations in `src/services`, reusable utilities in `src/utils`, and configuration in `src/config`.

Avoid duplicated business logic, validate external input, use async/await appropriately, and use centralized error handling. Version APIs under `/api/v1`. Store monetary values as integer paise. Use comments for complex logic where they clarify intent.

## Coding standards

Use meaningful, consistent names and write readable, maintainable JavaScript. Separate concerns and avoid hardcoded credentials or environment-specific values.

## Environment and security

- Reuse `Greenmince_Backend/.env`; do not create duplicate environment files.
- Never expose, log, or commit credentials. Do not print secret values in reports.
- Check that sensitive files are excluded from Git when repository state is available.
- Do not use production databases or credentials for development or testing.
- Do not introduce insecure temporary implementations.

## Testing and quality checks

- Add relevant automated tests alongside new functionality.
- Cover successful operations, invalid inputs, failure scenarios, authorization, and business rules as applicable.
- Do not change tests merely to hide implementation failures.
- Report actual test and check results. Never claim a check passed unless it was executed successfully.
- Run relevant tests and checks when authorized by the task. Do not run commands that modify files unless the task authorizes those changes.

## Git and file changes

- Preserve existing Git history and remote configuration.
- Do not automatically commit or push.
- Do not force-push, reset, or discard existing changes.
- Do not modify unrelated files.
- Report all files created, modified, or deleted.
- Get explicit approval before Git operations that change repository history.
- Install additional dependencies only with explicit approval.

## Codex execution workflow

For each development task:

1. Understand the request and inspect relevant existing files.
2. Identify the implementation scope.
3. Follow the existing architecture.
4. Implement only the requested functionality and avoid unrelated changes.
5. Execute relevant tests and checks when authorized.
6. Report the implementation, actual verification results, issues, assumptions, and incomplete work.
7. Stop and wait for the next instruction.

Ask for clarification when a business requirement is unclear instead of inventing business rules.

## Completion report

After each implementation task, report:

- Task objective and implementation summary.
- Files created, modified, or deleted.
- Dependencies added or changed.
- Tests and checks executed and their actual results.
- Issues or blockers.
- Assumptions and architectural decisions.
- Recommended next step.
