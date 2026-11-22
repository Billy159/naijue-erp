"""Render the next five-phase closeout reader to stdout before it is frozen."""

import argparse
import ast
from pathlib import Path
import textwrap


# The source literals on the left belong to the pinned original read template.
# Only their replacements belong to the current registration.
ROUND_BINDING = """\
jobs = index['jobs']
apply_prefix = 't45-r3-hall165-resume-auth-apply-'
generation = jobs['apply'].removeprefix(apply_prefix)
date, separator, round_number = generation.partition('-')
if (jobs['apply'] != apply_prefix + generation or not separator
        or len(date) != 8 or not date.isascii() or not date.isdigit()
        or not round_number.isascii() or not round_number.isdigit()
        or jobs['writer'] != 't45-r3-batched-real-hall165-resume-' + generation
        or jobs['stop'] != 't45-r3-hall165-resume-preserve-stop-' + generation
        or jobs['restore'] != 't45-r3-hall165-resume-auth-restore-' + generation):
    raise ValueError('Closeout jobs do not belong to the same registered round')
remote = (remote.replace('resume10_final_locked', f'resume{round_number}_final_locked')
          .replace('20261120-10', generation)
          .replace('EXACT_RESUME10_STOPPED', f'EXACT_RESUME{round_number}_STOPPED')
          .replace('registryCount=238', f"registryCount={index['newCount']}")
          .replace('rev.JOBS', 'JOBS'))
"""


def prepare_reader(source):
    lines = source.splitlines(keepends=True)
    render = next((node for node in ast.parse(source).body
                   if isinstance(node, ast.FunctionDef) and node.name == 'render'), None)
    if render is None:
        raise ValueError('Closeout reader is missing its render function')
    binding = textwrap.indent(ROUND_BINDING, ' ' * render.body[0].col_offset)
    if binding in ''.join(lines[render.lineno - 1:render.end_lineno]):
        return source
    expected = ['resume10_final_locked', '20261120-10', 'EXACT_RESUME10_STOPPED',
                'registryCount=238', 'rev.JOBS']
    for statement in render.body:
        if not isinstance(statement, ast.Assign) or len(statement.targets) != 1:
            continue
        target = statement.targets[0]
        if not isinstance(target, ast.Name) or target.id != 'remote':
            continue
        replacements = []
        call = statement.value
        while (isinstance(call, ast.Call) and isinstance(call.func, ast.Attribute)
               and call.func.attr == 'replace' and len(call.args) == 2 and not call.keywords
               and isinstance(call.args[0], ast.Constant) and isinstance(call.args[1], ast.Constant)):
            replacements.append(call.args[0].value)
            call = call.func.value
        if (replacements[::-1] == expected and isinstance(call, ast.Name) and call.id == 'remote'):
            lines[statement.lineno - 1:statement.end_lineno] = [binding]
            prepared = ''.join(lines)
            compile(prepared, '<prepared closeout reader>', 'exec')
            return prepared
    raise ValueError('Expected the five substitutions in the approved closeout template')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reader', type=Path, help='Phase owner’s next unsigned reader source')
    reader = parser.parse_args().reader
    print(prepare_reader(reader.read_text()), end='')
