#!/usr/bin/env python3
"""Explicit local MiniLM fixture. No downloads, installs, credentials or import-time I/O.

Run with --model-path, --model-sha256, --tokenizer-path, --tokenizer-sha256
and --port (0 selects an ephemeral port). The ready JSON includes evaluator_env.
--check-artifacts verifies bytes without loading dependencies or opening a port.
--self-test exercises synthetic safety/arithmetic fixtures, not model quality.

Pooling contract: https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2
Runtime API: https://onnxruntime.ai/docs/api/python/api_summary.html
"""

import argparse
import hashlib
import hmac
import json
import os
import re
import socket
import stat
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer


PROTOCOL = "agent-bus-embeddings-v1"
ENDPOINT_PATH = "/v1/agent-bus/embeddings"
MODEL = "sentence-transformers/all-MiniLM-L6-v2"
REVISION = "c9745ed1d9f207416be6d2e6f8de32d1f16199bf"
ORT_VERSION = "1.23.2"
TOKENIZERS_VERSION = "0.22.1"
DIMENSIONS = 384
MAX_TOKENS = 256
MAX_BODY = 1_048_576
MAX_RESPONSE = 4_194_304
READ_SECONDS = 10
INFERENCE_SECONDS = 30


class FixtureError(Exception):
    """Only static codes are exposed to the client or startup stderr."""


def read_artifact(path, expected_sha, limit):
    if not isinstance(path, str) or not os.path.isabs(path):
        raise FixtureError("absolute_artifact_path_required")
    if not isinstance(expected_sha, str) or not re.fullmatch(r"[a-f0-9]{64}", expected_sha):
        raise FixtureError("invalid_sha256")
    flags = os.O_RDONLY | os.O_NONBLOCK | getattr(os, "O_NOFOLLOW", 0)
    try:
        with os.fdopen(os.open(path, flags), "rb") as handle:
            info = os.fstat(handle.fileno())
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= limit:
                raise FixtureError("invalid_artifact_size_or_type")
            data = handle.read(limit + 1)
    except OSError:
        raise FixtureError("artifact_unreadable") from None
    if not 0 < len(data) <= limit:
        raise FixtureError("invalid_artifact_size_or_type")
    if not hmac.compare_digest(hashlib.sha256(data).hexdigest(), expected_sha):
        raise FixtureError("artifact_sha256_mismatch")
    return data


def configured_descriptor(model_sha, tokenizer_sha):
    return {
        "provider": "local-onnxruntime-cpu",
        "model": MODEL,
        "revision": REVISION + ":sha256:" + model_sha,
        "dimensions": DIMENSIONS,
        "representation": (
            "minilm-mask-mean-l2-max256-reject-raw-v1:tokenizer-sha256:"
            + tokenizer_sha + ":ort" + ORT_VERSION + ":tokenizers" + TOKENIZERS_VERSION
        ),
    }


def strict_json(data):
    def pairs(values):
        result = {}
        for key, value in values:
            if key in result:
                raise FixtureError("invalid_json")
            result[key] = value
        return result

    def constant(_value):
        raise FixtureError("invalid_json")

    try:
        return json.loads(data.decode("utf-8"), object_pairs_hook=pairs, parse_constant=constant)
    except (ValueError, UnicodeError, RecursionError):
        raise FixtureError("invalid_json") from None


def utf16_length(text):
    try:
        return len(text.encode("utf-16-le")) // 2
    except UnicodeError:
        raise FixtureError("invalid_text") from None


def validate_request(payload, descriptor):
    if type(payload) is not dict or set(payload) != {"protocol", "descriptor", "purpose", "texts"}:
        raise FixtureError("invalid_request")
    if payload["protocol"] != PROTOCOL:
        raise FixtureError("protocol_mismatch")
    actual = payload["descriptor"]
    if type(actual) is not dict or set(actual) != set(descriptor) or any(
        type(actual[key]) is not type(value) or actual[key] != value for key, value in descriptor.items()
    ):
        raise FixtureError("descriptor_mismatch")
    purpose, texts = payload["purpose"], payload["texts"]
    if purpose not in ("document", "query") or type(texts) is not list or not 1 <= len(texts) <= 32:
        raise FixtureError("invalid_request")
    if purpose == "query" and len(texts) != 1:
        raise FixtureError("invalid_request")
    total = 0
    for text in texts:
        if type(text) is not str or not text.strip() or "\0" in text:
            raise FixtureError("invalid_text")
        size = utf16_length(text)
        if size > (2048 if purpose == "query" else 8192):
            raise FixtureError("text_too_large")
        total += size
    if total > 65_536:
        raise FixtureError("batch_too_large")
    return texts


def prepare_inputs(tokenizer, np, texts):
    # Tokenization has truncation and padding disabled; count special tokens too.
    encoded = tokenizer.encode_batch(texts, add_special_tokens=True)
    if len(encoded) != len(texts) or any(not 1 <= len(item.ids) <= MAX_TOKENS or item.overflowing for item in encoded):
        raise FixtureError("token_limit_exceeded")
    width = max(len(item.ids) for item in encoded)
    ids = np.full((len(texts), width), tokenizer.token_to_id("[PAD]"), dtype=np.int64)
    mask = np.zeros_like(ids)
    types = np.zeros_like(ids)
    for i, item in enumerate(encoded):
        size = len(item.ids)
        if len(item.attention_mask) != size or len(item.type_ids) != size or any(v != 1 for v in item.attention_mask):
            raise FixtureError("invalid_tokenizer_output")
        if any(type(v) is not int or not 0 <= v < 30522 for v in item.ids) or any(v != 0 for v in item.type_ids):
            raise FixtureError("invalid_tokenizer_output")
        ids[i, :size] = item.ids
        mask[i, :size] = item.attention_mask
        types[i, :size] = item.type_ids
    return {"input_ids": ids, "attention_mask": mask, "token_type_ids": types}


def pool_and_normalize(np, hidden, mask):
    if hidden.shape != (*mask.shape, DIMENSIONS) or not np.isfinite(hidden).all():
        raise FixtureError("invalid_model_output")
    expanded = mask.astype(np.float32)[..., None]
    counts = expanded.sum(axis=1)
    if (counts <= 0).any():
        raise FixtureError("invalid_attention_mask")
    pooled = (hidden.astype(np.float32) * expanded).sum(axis=1) / counts
    norms = np.linalg.norm(pooled, axis=1, keepdims=True)
    if not np.isfinite(norms).all() or (norms <= 0).any():
        raise FixtureError("invalid_model_output")
    result = pooled / norms
    if not np.isfinite(result).all():
        raise FixtureError("invalid_model_output")
    return result.tolist()


class MiniLM:
    def __init__(self, model_bytes, tokenizer_bytes, descriptor):
        # These dependencies must already exist in the operator's isolated environment.
        import numpy as np
        import onnxruntime as ort
        import tokenizers

        if ort.__version__ != ORT_VERSION or tokenizers.__version__ != TOKENIZERS_VERSION:
            raise FixtureError("runtime_version_mismatch")
        ort.disable_telemetry_events()
        self.np, self.ort, self.descriptor = np, ort, dict(descriptor)
        self.tokenizer = tokenizers.Tokenizer.from_str(tokenizer_bytes.decode("utf-8"))
        self.tokenizer.no_truncation()
        self.tokenizer.no_padding()
        if self.tokenizer.get_vocab_size(with_added_tokens=True) != 30522 or any(
            self.tokenizer.token_to_id(token) != index for token, index in (("[PAD]", 0), ("[CLS]", 101), ("[SEP]", 102))
        ):
            raise FixtureError("unexpected_minilm_tokenizer")
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        options.log_severity_level = 4
        # Load the verified bytes, not paths reopened after verification. Self-contained ONNX only.
        self.session = ort.InferenceSession(model_bytes, sess_options=options, providers=["CPUExecutionProvider"])
        self.session.disable_fallback()
        if self.session.get_providers() != ["CPUExecutionProvider"]:
            raise FixtureError("unexpected_execution_provider")
        inputs = self.session.get_inputs()
        self.input_names = {item.name for item in inputs}
        if self.input_names not in ({"input_ids", "attention_mask"}, {"input_ids", "attention_mask", "token_type_ids"}) or any(
            item.type != "tensor(int64)" or len(item.shape) != 2 for item in inputs
        ):
            raise FixtureError("unexpected_model_inputs")
        output = next((item for item in self.session.get_outputs() if item.name == "last_hidden_state"), None)
        if output is None or output.type != "tensor(float)" or len(output.shape) != 3 or output.shape[2] != DIMENSIONS:
            raise FixtureError("unexpected_model_output")
        self.runtime_versions = {"onnxruntime": ort.__version__, "tokenizers": tokenizers.__version__, "numpy": np.__version__}

    def embed(self, texts):
        inputs = prepare_inputs(self.tokenizer, self.np, texts)
        run = self.ort.RunOptions()
        run.log_severity_level = 4
        expired = threading.Event()

        def terminate():
            expired.set()
            run.terminate = True

        timer = threading.Timer(INFERENCE_SECONDS, terminate)
        timer.daemon = True
        timer.start()
        try:
            hidden = self.session.run(["last_hidden_state"], {key: inputs[key] for key in self.input_names}, run)[0]
            if expired.is_set():
                raise FixtureError("inference_timeout")
            return pool_and_normalize(self.np, hidden, inputs["attention_mask"])
        except Exception:
            raise FixtureError("inference_timeout" if expired.is_set() else "inference_failed") from None
        finally:
            timer.cancel()


class LocalServer(HTTPServer):
    request_queue_size = 1
    allow_reuse_address = False

    def __init__(self, address, backend):
        if address[0] not in ("127.0.0.1", "::1"):
            raise FixtureError("loopback_required")
        self.address_family = socket.AF_INET6 if address[0] == "::1" else socket.AF_INET
        self.backend = backend
        super().__init__(address, Handler)

    def handle_error(self, _request, _address):
        pass  # Do not print request text, local paths or runtime tracebacks.


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"
    server_version = "AgentBusEmbeddingFixture/1"
    sys_version = ""

    def log_message(self, _format, *_args):
        pass

    def handle(self):
        self.connection.settimeout(READ_SECONDS)

        def expire():
            try:
                self.connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

        # A wall deadline also covers slow-drip request lines/headers/body.
        self.read_timer = threading.Timer(READ_SECONDS, expire)
        self.read_timer.daemon = True
        self.read_timer.start()
        try:
            super().handle()
        finally:
            self.read_timer.cancel()

    def send_error(self, code, message=None, explain=None):
        self.respond(code, {"error": "invalid_http_request"})

    def respond(self, status, payload):
        body = json.dumps(payload, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode("utf-8")
        if len(body) > MAX_RESPONSE:
            raise FixtureError("response_too_large")
        self.close_connection = True
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        try:
            if self.path != ENDPOINT_PATH or self.client_address[0] not in ("127.0.0.1", "::1"):
                raise FixtureError("invalid_endpoint")
            if self.headers.get("Origin") is not None or self.headers.get("Authorization") is not None:
                raise FixtureError("browser_or_credential_request_rejected")
            if self.headers.get("Transfer-Encoding") is not None or self.headers.get("Content-Encoding") is not None:
                raise FixtureError("unsupported_encoding")
            lengths = self.headers.get_all("Content-Length", [])
            if len(lengths) != 1 or not re.fullmatch(r"[1-9]\d{0,6}", lengths[0]) or int(lengths[0]) > MAX_BODY:
                raise FixtureError("invalid_content_length")
            if self.headers.get_all("Content-Type", []) != ["application/json"]:
                raise FixtureError("invalid_content_type")
            address, port = self.server.server_address[:2]
            host = f"[{address}]:{port}" if address == "::1" else f"{address}:{port}"
            if self.headers.get_all("Host", []) != [host]:
                raise FixtureError("invalid_host")
            data = self.rfile.read(int(lengths[0]))
            if len(data) != int(lengths[0]):
                raise FixtureError("incomplete_body")
            payload = strict_json(data)
            backend = self.server.backend
            texts = validate_request(payload, backend.descriptor)
            self.read_timer.cancel()
            embeddings = backend.embed(texts)
            self.respond(200, {"protocol": PROTOCOL, "descriptor": dict(backend.descriptor), "embeddings": embeddings})
        except FixtureError as error:
            self.respond(400, {"error": str(error)})
        except (OSError, ValueError, RecursionError):
            self.close_connection = True
        except Exception:
            self.respond(500, {"error": "inference_failed"})


def self_test():
    import http.client
    import tempfile
    import unittest
    from types import SimpleNamespace
    import numpy as np

    descriptor = configured_descriptor("a" * 64, "b" * 64)

    class Checks(unittest.TestCase):
        def test_artifact_pinning(self):
            with tempfile.TemporaryDirectory(prefix="semantic-artifact-") as root:
                path = os.path.join(root, "artifact")
                with open(path, "wb") as handle:
                    handle.write(b"synthetic-artifact")
                digest = hashlib.sha256(b"synthetic-artifact").hexdigest()
                self.assertEqual(read_artifact(path, digest, 100), b"synthetic-artifact")
                for expected, limit in (("0" * 64, 100), (digest, 1)):
                    with self.assertRaises(FixtureError):
                        read_artifact(path, expected, limit)

        def test_exact_protocol(self):
            payload = {"protocol": PROTOCOL, "descriptor": descriptor, "purpose": "query", "texts": ["test"]}
            self.assertEqual(validate_request(payload, descriptor), ["test"])
            for field, value in (("revision", "other"), ("dimensions", 384.0), ("representation", "other")):
                with self.assertRaises(FixtureError):
                    validate_request({**payload, "descriptor": {**descriptor, field: value}}, descriptor)
            for data in (b'{"x":1,"x":2}', b'{"x":NaN}'):
                with self.assertRaises(FixtureError):
                    strict_json(data)

        def test_token_limit_and_padding(self):
            def encoded(size):
                return SimpleNamespace(ids=[101] * size, attention_mask=[1] * size, type_ids=[0] * size, overflowing=[])

            tokenizer = SimpleNamespace(token_to_id=lambda _token: 0,
                                        encode_batch=lambda _texts, **_kwargs: [encoded(256), encoded(2)])
            inputs = prepare_inputs(tokenizer, np, ["a", "b"])
            self.assertEqual(inputs["input_ids"].shape, (2, 256))
            self.assertEqual(int(inputs["attention_mask"][1].sum()), 2)
            tokenizer.encode_batch = lambda _texts, **_kwargs: [encoded(257)]
            with self.assertRaisesRegex(FixtureError, "token_limit_exceeded"):
                prepare_inputs(tokenizer, np, ["a"])

        def test_mask_mean_and_l2(self):
            hidden = np.zeros((1, 3, 384), dtype=np.float32)
            hidden[0, 0, :2] = [3, 4]
            hidden[0, 2, :] = 9999  # Padding must have no influence.
            result = np.array(pool_and_normalize(np, hidden, np.array([[1, 1, 0]])))
            np.testing.assert_allclose(result[0, :2], [0.6, 0.8], atol=1e-7)
            self.assertAlmostEqual(float(np.linalg.norm(result)), 1, places=6)
            with self.assertRaises(FixtureError):
                pool_and_normalize(np, np.zeros_like(hidden), np.array([[1, 1, 0]]))

        def test_http_contract(self):
            backend = SimpleNamespace(descriptor=descriptor, embed=lambda texts: [[1.0] + [0.0] * 383 for _ in texts])
            with LocalServer(("127.0.0.1", 0), backend) as server:
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    for protocol, status in ((PROTOCOL, 200), ("wrong", 400)):
                        client = http.client.HTTPConnection(*server.server_address, timeout=5)
                        body = json.dumps({"protocol": protocol, "descriptor": descriptor, "purpose": "query", "texts": ["fixture"]})
                        client.request("POST", ENDPOINT_PATH, body, {"Content-Type": "application/json"})
                        response = client.getresponse()
                        self.assertEqual(response.status, status)
                        payload = json.loads(response.read())
                        if status == 200:
                            self.assertEqual(payload["descriptor"], descriptor)
                            self.assertEqual(len(payload["embeddings"][0]), 384)
                        client.close()
                finally:
                    server.shutdown()
                    thread.join(timeout=5)

    previous = os.environ.get("AGENT_BUS_DIR")
    try:
        with tempfile.TemporaryDirectory(prefix="agent-bus-model-server-test-") as directory:
            os.environ["AGENT_BUS_DIR"] = directory
            result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Checks))
            return 0 if result.wasSuccessful() else 1
    finally:
        if previous is None:
            os.environ.pop("AGENT_BUS_DIR", None)
        else:
            os.environ["AGENT_BUS_DIR"] = previous


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-path")
    parser.add_argument("--model-sha256")
    parser.add_argument("--tokenizer-path")
    parser.add_argument("--tokenizer-sha256")
    parser.add_argument("--host", choices=("127.0.0.1", "::1"), default="127.0.0.1")
    parser.add_argument("--port", type=int)
    parser.add_argument("--check-artifacts", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    if not all((args.model_path, args.model_sha256, args.tokenizer_path, args.tokenizer_sha256)):
        raise FixtureError("explicit_artifact_paths_and_sha256_required")
    if not args.check_artifacts and (args.port is None or not 0 <= args.port <= 65535):
        raise FixtureError("explicit_port_required")
    model_bytes = read_artifact(args.model_path, args.model_sha256, 512 * 1024 * 1024)
    tokenizer_bytes = read_artifact(args.tokenizer_path, args.tokenizer_sha256, 16 * 1024 * 1024)
    descriptor = configured_descriptor(args.model_sha256, args.tokenizer_sha256)
    if args.check_artifacts:
        print(json.dumps({"event": "artifacts_verified", "descriptor": descriptor, "model_loaded": False, "network_calls": 0}), flush=True)
        return 0
    backend = MiniLM(model_bytes, tokenizer_bytes, descriptor)
    del model_bytes, tokenizer_bytes
    with LocalServer((args.host, args.port), backend) as server:
        address, port = server.server_address[:2]
        endpoint = f"http://[{address}]:{port}" if address == "::1" else f"http://{address}:{port}"
        print(json.dumps({"event": "ready", "endpoint": endpoint, "descriptor": descriptor,
                          "runtime_versions": backend.runtime_versions,
                          "evaluator_env": {"AGENT_BUS_SEMANTIC_EVAL_ENDPOINT": endpoint,
                                            "AGENT_BUS_SEMANTIC_EVAL_DESCRIPTOR": json.dumps(descriptor, separators=(",", ":")),
                                            "AGENT_BUS_SEMANTIC_EVAL_LOCAL_ONLY": "1"}}), flush=True)
        server.serve_forever(poll_interval=0.2)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(0)
    except FixtureError as error:
        print(json.dumps({"event": "failed", "error": str(error)}), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print(json.dumps({"event": "failed", "error": "local_fixture_initialization_failed"}), file=sys.stderr)
        sys.exit(1)
