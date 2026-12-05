"""Remove only the explicitly seeded encrypted credential from the isolated live-review DB."""
from pathlib import Path
import json
import os
import sqlite3

assert os.environ.get('SCHOLAR_LIVE_REVIEW') == '1'
root = Path(__file__).resolve().parents[1]
session = json.loads((root / '.build/live-review-session.json').read_text(encoding='utf-8-sig'))
library = Path(session['library']).resolve()
assert library.is_relative_to((root / '.build/live-review').resolve())
database = library / 'scholar.sqlite'
assert database.is_file()
with sqlite3.connect(database) as connection:
    connection.execute('PRAGMA secure_delete=ON')
    connection.execute("DELETE FROM settings WHERE key LIKE 'ai.secret.%'")
    connection.commit()
    connection.execute('PRAGMA wal_checkpoint(TRUNCATE)')
    connection.execute('VACUUM')
    assert connection.execute("SELECT count(*) FROM settings WHERE key LIKE 'ai.secret.%'").fetchone()[0] == 0
print('Isolated live-review encrypted credentials removed; original user settings untouched.')
