# Add CAPTCHA solving to code

1. `get_task_schema(task_type)` for the parameters. The schema uses the API's field names; each
   SDK uses its own idiomatic names, which the examples show.
2. Optionally try the parameters once with `solve_task`.
3. `get_sdk_example(language, task_type)` for the official example and the install command.
   Languages: python, go, javascript (TypeScript), rust, java.
4. Read the API key from the `EZCAPSOLVER_API_KEY` environment variable or a secret store; never
   hard-code it.
5. Handle errors: the SDKs raise typed errors. See
   `get_sdk_example(language, topic="logging_and_errors")`.
6. For many tasks at once, see `get_sdk_example(language, topic="concurrency")`.
