# Troubleshooting

1. For any error code, call `explain_error(code)`: it says what the code means, whether retrying
   helps, and whether repeating it risks getting the key temporarily blocked.
2. When `solve_task` succeeded but the website rejected the token, the usual causes are:
   - the wrong task type or variant (v2 or v3, Enterprise, S9, invisible);
   - the wrong `websiteKey` or `pageAction`, or a `websiteURL` from another page;
   - a token that expired or was used twice;
   - a follow-up request from another IP or User-Agent than `binding_requirements` asks for.
3. Failed tasks are not charged. A `TIMEOUT` while waiting is not a failure: the task may still
   finish, so collect it with `get_task_result` instead of creating a new one.
4. `AUTH_FAILED` and `INSUFFICIENT_BALANCE` pause the paid tools. Ask the user to fix the key or
   top up, then call `get_balance`, which resumes them.
5. `LIMIT_REACHED` comes from this server's guardrails. Do not work around it; ask the user
   whether to raise the limit.
6. Proxy errors: check the format with `get_task_schema` (FunCaptcha uses
   `protocol://host:port:username:password`, every other type
   `protocol://username:password@host:port`).
