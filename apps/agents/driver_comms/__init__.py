"""Driver communication workflows (v0.7.4): template rendering and
quiet-hours rules, mirrored from the TypeScript service
(apps/api/src/services/driverCommunicationService.ts).

A driver message is a draft until a human approves it; this module
holds only the pure rendering and scheduling rules, never a send.
"""

from driver_comms.render import (
    ALLOWED_PLACEHOLDERS,
    BUILT_IN_TEMPLATES,
    is_quiet_hours,
    render_template,
)

__all__ = [
    "ALLOWED_PLACEHOLDERS",
    "BUILT_IN_TEMPLATES",
    "is_quiet_hours",
    "render_template",
]
