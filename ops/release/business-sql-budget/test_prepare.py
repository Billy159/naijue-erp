import hashlib
import json
import unittest
from prepare import render

SRC = (b'{"build":{"id":"fixture"},"postgres":{"statementTimeoutMillis":2000,'
       b'"queryTimeoutMillis":2500,"lockTimeoutMillis":1000,"max":1,'
       b'"acquisitionTimeoutMillis":2000},"unrelated":{"id":"unchanged"}}')


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


class PrepareTest(unittest.TestCase):
    def test_changes_only_the_two_owned_settings_and_round_trips(self):
        output = render(SRC, sha(SRC), 'apply')
        expected = json.loads(SRC)
        expected['postgres'].update(statementTimeoutMillis=5000, queryTimeoutMillis=5500)
        self.assertEqual(json.loads(output), expected)
        self.assertEqual(json.loads(render(output, sha(output), 'rollback')), json.loads(SRC))

    def test_wrong_digest_is_rejected(self):
        with self.assertRaises(ValueError):
            render(SRC, '0' * 64, 'apply')

    def test_unexpected_or_mixed_pair_is_rejected(self):
        wrong = SRC.replace(b'2500', b'5500')
        with self.assertRaises(ValueError):
            render(wrong, sha(wrong), 'apply')

    def test_duplicate_json_or_non_integer_is_rejected(self):
        for wrong in (SRC.replace(b'2500', b'2500.0'),
                      SRC.replace(b'"queryTimeoutMillis":2500', b'"queryTimeoutMillis":2500,"queryTimeoutMillis":2500')):
            with self.assertRaises(ValueError):
                render(wrong, sha(wrong), 'apply')


if __name__ == '__main__':
    unittest.main()
