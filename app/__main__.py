import sys

if len(sys.argv) > 1 and sys.argv[1] == "serve":
    # First, before the rest of the app is imported: roll back a self-update that
    # crash-loops (app/bootguard.py; it never raises).
    from app import bootguard

    bootguard.at_start()

from app.cli import main

sys.exit(main())
