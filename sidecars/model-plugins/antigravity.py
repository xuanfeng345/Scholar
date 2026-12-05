"""Run a text request through the optional official Antigravity SDK."""

import asyncio
import json
from pathlib import Path
import sys
import tempfile


async def main():
    from google.antigravity import Agent, CapabilitiesConfig, LocalAgentConfig
    from google.antigravity.hooks import policy
    from google.antigravity.types import BuiltinTools

    probe = sys.argv[1:] == ["--probe"]
    if probe:
        request = {"model": "probe", "key": "probe", "messages": []}
    else:
        data = sys.stdin.buffer.read(1024 * 1024 + 1)
        if len(data) > 1024 * 1024:
            raise ValueError("input too large")
        request = json.loads(data)
    messages = request["messages"]
    # Run in a per-request directory and load no workspace files or extensions.
    with tempfile.TemporaryDirectory(prefix="scholar-antigravity-", dir=Path.cwd()) as work:
        config = LocalAgentConfig(
            model=request["model"], api_key=request["key"], vertex=False,
            system_instructions="\n\n".join(m["content"] for m in messages if m["role"] == "system"),
            capabilities=CapabilitiesConfig(
                enabled_tools=[BuiltinTools.FINISH], enable_subagents=False),
            policies=[policy.deny_all(), policy.allow("finish")],
            tools=[], mcp_servers=[], skills_paths=[], subagents=[],
            workspaces=[work], app_data_dir=work, save_dir=work,
        )
        if probe:
            return {"answer": "ready"}
        prompt = "\n\n".join(m["content"] for m in messages if m["role"] != "system")
        async with Agent(config) as agent:
            response = await agent.chat(prompt)
            answer = await response.text()
    if not isinstance(answer, str) or not answer.strip() or len(answer.encode()) > 512 * 1024:
        raise ValueError("invalid output")
    if len(request["key"]) >= 8 and request["key"] in answer:
        raise ValueError("invalid output")
    return {"answer": answer}


try:
    result = asyncio.run(main())
except ImportError:
    result = {"error": "runtime"}
except Exception:
    result = {"error": "failed"}
print(json.dumps(result, ensure_ascii=True))

