"""``static`` sources return their ``value``."""

import copy


async def fetch(src, ctx):
    return copy.deepcopy(src.get("value"))
