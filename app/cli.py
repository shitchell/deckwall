"""Command-line entry point. Each subcommand registers itself in build_parser()."""

import argparse
import sys

from app import VERSION

PROG = "deckwall"


def cmd_version(args):
    print("{} {}".format(PROG, VERSION))
    return 0


def cmd_serve(args):
    # Replaced by the real server wiring in Task 11.
    print("serve: not implemented yet", file=sys.stderr)
    return 2


def build_parser():
    parser = argparse.ArgumentParser(
        prog=PROG, description="Dashboard server and client."
    )
    sub = parser.add_subparsers(dest="command", metavar="COMMAND")
    sub.required = True

    p = sub.add_parser("serve", help="run the server")
    p.set_defaults(func=cmd_serve)

    p = sub.add_parser("version", help="print the version")
    p.set_defaults(func=cmd_version)

    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    return args.func(args)
