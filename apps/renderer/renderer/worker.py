"""Lease-based P4 renderer. HTTP uploads read fixed chunks, never the entire MP4."""

import base64
import http.client
import json
import os
import signal
import socket
import threading
from pathlib import Path
from urllib.parse import urlsplit

from .encode import render_video
from .maps import load_map, manifest


class ApiError(RuntimeError):
    def __init__(self, status):
        self.status = status
        super().__init__(f"API returned HTTP {status}")


class Api:
    def __init__(self, url, secret):
        self.url = urlsplit(url)
        if self.url.scheme not in ("http", "https") or not self.url.hostname:
            raise ValueError("API_URL must be an HTTP(S) origin")
        if self.url.scheme == "http" and self.url.hostname not in (
            "localhost", "127.0.0.1", "api"
        ):
            raise ValueError("Remote renderer connections require HTTPS")
        self.secret = secret

    def request(self, method, path, data=None, lease=None, video=None, metadata=None):
        kind = (http.client.HTTPSConnection if self.url.scheme == "https"
                else http.client.HTTPConnection)
        connection = kind(self.url.hostname, self.url.port, timeout=180)
        headers = {"X-Renderer-Secret": self.secret}
        if lease:
            headers["X-Job-Lease"] = lease
        try:
            if video:
                headers.update({
                    "Content-Type": "video/mp4", "Content-Length": str(video.stat().st_size),
                    "X-Video-Metadata": base64.b64encode(json.dumps(metadata).encode()).decode(),
                })
                connection.putrequest(method, path)
                for key, value in headers.items():
                    connection.putheader(key, value)
                connection.endheaders()
                with video.open("rb") as source:
                    while chunk := source.read(256 * 1024):
                        connection.send(chunk)
            else:
                headers["Content-Type"] = "application/json"
                connection.request(method, path, json.dumps(data or {}).encode(), headers)
            response = connection.getresponse()
            payload = response.read(1024 * 1024)
            if not 200 <= response.status < 300:
                raise ApiError(response.status)
            return json.loads(payload)
        finally:
            connection.close()


def process_job(api, job, folder, stop):
    path = f"/internal/jobs/{job['id']}"
    lease = job["lease"]
    done, lost = threading.Event(), threading.Event()

    def heartbeat():
        while not done.wait(60):
            try:
                api.request("POST", path + "/heartbeat", lease=lease)
            except ApiError as error:
                if error.status == 409:
                    lost.set()
                    return
            except (OSError, http.client.HTTPException):
                pass  # A transient heartbeat failure does not immediately abandon the lease.

    thread = threading.Thread(target=heartbeat, daemon=True)
    thread.start()
    output = folder / f"{job['id']}.mp4"
    try:
        metadata = render_video(load_map(job["map_id"], job["seed"]), job["seed"], output,
                                replay=job.get("params", {}).get("replay"))
        metadata["map_id"] = job["map_id"]
        metadata["title"] = job["map_id"].replace("_", " ").title()
        if lost.is_set() or stop.is_set():
            return
        for attempt in range(3):
            try:
                api.request("PUT", path + "/video", lease=lease, video=output, metadata=metadata)
                print(f"Completed job {job['id']}", flush=True)
                return
            except ApiError as error:
                if error.status < 500:
                    raise
            except (OSError, http.client.HTTPException):
                if attempt == 2:
                    raise
            if stop.wait(2 ** attempt):
                return
        raise RuntimeError("Upload retries exhausted")
    except (ValueError, RuntimeError, OSError, http.client.HTTPException) as error:
        # Only a controlled error code goes to D1; secrets and response bodies stay out of logs.
        print(f"Job failed ({type(error).__name__})", flush=True)
        if not lost.is_set():
            try:
                api.request("POST", path + "/fail", {"error": "RENDER_FAILED"}, lease=lease)
            except (OSError, RuntimeError, http.client.HTTPException):
                pass
    finally:
        done.set()
        thread.join(timeout=2)
        output.unlink(missing_ok=True)
        output.with_suffix(".json").unlink(missing_ok=True)


def main():
    secret = os.environ.get("RENDERER_SECRET", "")
    if len(secret) < 24:
        raise ValueError("RENDERER_SECRET must be configured")
    api = Api(os.environ.get("API_URL", "http://127.0.0.1:8787"), secret)
    folder = Path(os.environ.get("RENDERER_DATA", "/data"))
    folder.mkdir(parents=True, exist_ok=True)
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    maps = [{key: item[key] for key in ("id", "kind", "name")} for item in manifest()]
    maps.append({"id": "random_composition", "kind": "random_composition",
                 "name": "Seeded generator"})
    registered = False
    while not stop.is_set():
        try:
            if not registered:
                api.request("POST", "/internal/maps", maps)
                registered = True
                print("Renderer registered; waiting for jobs", flush=True)
            job = api.request("POST", "/internal/jobs/claim",
                              {"worker_id": socket.gethostname()})["job"]
            if job:
                process_job(api, job, folder, stop)
                if os.environ.get("RENDERER_ONCE") == "1":
                    return
            else:
                stop.wait(5)
        except (OSError, RuntimeError, http.client.HTTPException) as error:
            print(f"Renderer connection retry ({type(error).__name__})", flush=True)
            stop.wait(10)


if __name__ == "__main__":
    main()
