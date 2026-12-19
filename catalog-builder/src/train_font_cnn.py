#!/usr/bin/env python3
"""
Contrastive Metric-Learning CNN Trainer & Fast CUDA Embedding Server for Khototi v8.0.
Trains a compact 57k-param Depthwise-Separable ConvNet on CUDA using InfoNCE across
unseen text strips, verifies held-out recall (quantized Int8), and exports folded weights
for zero-dependency pure-JS inference in Electron.
"""
import argparse
import base64
import json
import math
import os
import random
import struct
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F


class TypoCNN(nn.Module):
    def __init__(self, emb_dim=128):
        super().__init__()
        self.stem_conv = nn.Conv2d(1, 24, kernel_size=3, stride=2, padding=1, bias=False)
        self.stem_bn = nn.BatchNorm2d(24)

        self.dw1 = nn.Conv2d(24, 24, kernel_size=3, padding=1, groups=24, bias=False)
        self.bn1a = nn.BatchNorm2d(24)
        self.pw1 = nn.Conv2d(24, 48, kernel_size=1, bias=False)
        self.bn1b = nn.BatchNorm2d(48)

        self.dw2 = nn.Conv2d(48, 48, kernel_size=3, padding=1, groups=48, bias=False)
        self.bn2a = nn.BatchNorm2d(48)
        self.pw2 = nn.Conv2d(48, 64, kernel_size=1, bias=False)
        self.bn2b = nn.BatchNorm2d(64)

        self.dw3 = nn.Conv2d(64, 64, kernel_size=3, padding=1, groups=64, bias=False)
        self.bn3a = nn.BatchNorm2d(64)
        self.pw3 = nn.Conv2d(64, 96, kernel_size=1, bias=False)
        self.bn3b = nn.BatchNorm2d(96)

        self.dw4 = nn.Conv2d(96, 96, kernel_size=3, padding=1, groups=96, bias=False)
        self.bn4a = nn.BatchNorm2d(96)
        self.pw4 = nn.Conv2d(96, 128, kernel_size=1, bias=False)
        self.bn4b = nn.BatchNorm2d(128)

        self.head = nn.Linear(256, emb_dim, bias=True)

    def forward(self, x):
        x = F.relu(self.stem_bn(self.stem_conv(x)))

        x = F.relu(self.bn1a(self.dw1(x)))
        x = F.relu(self.bn1b(self.pw1(x)))
        x = F.max_pool2d(x, 2)

        x = F.relu(self.bn2a(self.dw2(x)))
        x = F.relu(self.bn2b(self.pw2(x)))
        x = F.max_pool2d(x, 2)

        x = F.relu(self.bn3a(self.dw3(x)))
        x = F.relu(self.bn3b(self.pw3(x)))

        x = F.relu(self.bn4a(self.dw4(x)))
        x = F.relu(self.bn4b(self.pw4(x)))

        avg_p = x.mean(dim=(2, 3))
        max_p = x.amax(dim=(2, 3))
        feat = torch.cat([avg_p, max_p], dim=1)
        emb = self.head(feat)
        return F.normalize(emb, p=2, dim=1)


def fold_conv_bn(conv, bn):
    w = conv.weight.detach().clone().float()
    mean = bn.running_mean.detach().float()
    var = bn.running_var.detach().float()
    gamma = bn.weight.detach().float()
    beta = bn.bias.detach().float()
    eps = bn.eps
    scale = gamma / torch.sqrt(var + eps)
    # w shape: [out_c, in_c_per_group, kH, kW]
    w_folded = w * scale.view(-1, 1, 1, 1)
    b_folded = beta - mean * scale
    return w_folded, b_folded


def export_folded_weights_json(model, out_path):
    model.eval()
    pairs = [
        ("stem", model.stem_conv, model.stem_bn),
        ("dw1", model.dw1, model.bn1a),
        ("pw1", model.pw1, model.bn1b),
        ("dw2", model.dw2, model.bn2a),
        ("pw2", model.pw2, model.bn2b),
        ("dw3", model.dw3, model.bn3a),
        ("pw3", model.pw3, model.bn3b),
        ("dw4", model.dw4, model.bn4a),
        ("pw4", model.pw4, model.bn4b),
    ]
    layers = {}
    for name, conv, bn in pairs:
        wf, bf = fold_conv_bn(conv, bn)
        layers[name] = {
            "shape": list(wf.shape),
            "stride": conv.stride[0],
            "padding": conv.padding[0],
            "groups": conv.groups,
            "w_b64": base64.b64encode(wf.cpu().numpy().astype("<f4").tobytes()).decode("ascii"),
            "b_b64": base64.b64encode(bf.cpu().numpy().astype("<f4").tobytes()).decode("ascii"),
        }
    hw = model.head.weight.detach().float().cpu().numpy().astype("<f4")
    hb = model.head.bias.detach().float().cpu().numpy().astype("<f4")
    layers["head"] = {
        "in": int(hw.shape[1]),
        "out": int(hw.shape[0]),
        "w_b64": base64.b64encode(hw.tobytes()).decode("ascii"),
        "b_b64": base64.b64encode(hb.tobytes()).decode("ascii"),
    }
    payload = {"version": 1, "inputW": 224, "inputH": 64, "embDim": 128, "layers": layers}
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f)
    print(f"[train_font_cnn] Exported folded JS weights -> {out_path} ({os.path.getsize(out_path) / 1024:.1f} KB)")


def augment_batch(x):
    # Mild crop jitter & thickness/contrast perturbation simulating user screenshots
    b, c, h, w = x.shape
    if random.random() < 0.7:
        sx = random.randint(-4, 4)
        sy = random.randint(-2, 2)
        if sx != 0 or sy != 0:
            x = torch.roll(x, shifts=(sy, sx), dims=(2, 3))
    if random.random() < 0.5:
        gain = torch.empty((b, 1, 1, 1), device=x.device).uniform_(0.78, 1.18)
        noise = torch.empty_like(x).uniform_(-0.04, 0.04)
        x = (x * gain + noise).clamp(0.0, 1.0)
    return x


def eval_recall(model, device, val_data, val_meta):
    model.eval()
    ar_idx = [i for i, m in enumerate(val_meta) if m["ar"] == 1]
    en_idx = [i for i, m in enumerate(val_meta) if m["ar"] == 0]

    with torch.no_grad():
        strip0 = torch.from_numpy(val_data[:, 0]).unsqueeze(1).to(device).float() / 255.0
        strip1 = torch.from_numpy(val_data[:, 1]).unsqueeze(1).to(device).float() / 255.0
        strip2 = torch.from_numpy(val_data[:, 2]).unsqueeze(1).to(device).float() / 255.0

        emb0 = model(strip0).cpu().numpy()
        # Quantize gallery embeddings to Int8 exact production parity!
        emb0_q = np.clip(np.round(emb0 * 127.0), -127, 127).astype(np.float32) / 127.0
        emb1 = model(strip1).cpu().numpy()
        emb2 = model(strip2).cpu().numpy()

    def score_group(indices, query_embs, name):
        if not indices:
            return
        sub_g = emb0_q[indices]  # [M, 128]
        t1 = t5 = t10 = 0
        for rank_i, global_i in enumerate(indices):
            q = query_embs[global_i]
            sims = sub_g @ q
            order = np.argsort(-sims)
            pos = int(np.where(order == rank_i)[0][0])
            if pos == 0:
                t1 += 1
            if pos < 5:
                t5 += 1
            if pos < 10:
                t10 += 1
        m = len(indices)
        print(f"  [UNSEEN {name} N={m}] Top-1: {t1}/{m} ({t1/m*100:.1f}%) | Top-5: {t5}/{m} ({t5/m*100:.1f}%) | Top-10: {t10}/{m} ({t10/m*100:.1f}%)")

    score_group(ar_idx, emb1, "ARABIC (Unseen Phrase)")
    score_group(en_idx, emb1, "ENGLISH ALL-CAPS vs Mixed")
    score_group(en_idx, emb2, "ENGLISH Mixed vs Mixed")


def train(train_dir, weights_out, epochs=55, batch_size=128):
    t0 = time.time()
    meta = json.load(open(os.path.join(train_dir, "train_meta.json"), "r", encoding="utf-8"))
    w, h = meta["w"], meta["h"]
    fonts = meta["fonts"]
    n_fonts = len(fonts)
    raw = np.fromfile(os.path.join(train_dir, "train_strips.bin"), dtype=np.uint8)
    data = raw.reshape(n_fonts, 3, h, w)

    # Split 300 unseen validation fonts (150 AR, 150 EN)
    rng = np.random.default_rng(42)
    ar_all = [i for i, f in enumerate(fonts) if f["ar"] == 1]
    en_all = [i for i, f in enumerate(fonts) if f["ar"] == 0]
    rng.shuffle(ar_all)
    rng.shuffle(en_all)
    val_ar = ar_all[:min(150, len(ar_all) // 4)]
    val_en = en_all[:min(150, len(en_all) // 4)]
    val_indices = val_ar + val_en
    val_set = set(val_indices)
    train_indices = [i for i in range(n_fonts) if i not in val_set]

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[train_font_cnn] Device: {device} | Train fonts: {len(train_indices)} | Unseen Val fonts: {len(val_indices)}")

    model = TypoCNN(emb_dim=128).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=3e-3, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=epochs)
    tau = 0.08

    train_data_np = data[train_indices]
    n_train = len(train_indices)

    for ep in range(1, epochs + 1):
        model.train()
        perm = rng.permutation(n_train)
        total_loss = 0.0
        steps = 0
        for s in range(0, n_train - batch_size + 1, batch_size):
            b_idx = perm[s : s + batch_size]
            p_pairs = rng.integers(0, 3, size=(batch_size, 2))
            # Force two distinct phrase strips per font
            for j in range(batch_size):
                if p_pairs[j, 0] == p_pairs[j, 1]:
                    p_pairs[j, 1] = (p_pairs[j, 0] + rng.integers(1, 3)) % 3

            x_a = torch.from_numpy(train_data_np[b_idx, p_pairs[:, 0]]).unsqueeze(1).to(device).float() / 255.0
            x_b = torch.from_numpy(train_data_np[b_idx, p_pairs[:, 1]]).unsqueeze(1).to(device).float() / 255.0
            x_a = augment_batch(x_a)
            x_b = augment_batch(x_b)

            z_a = model(x_a)
            z_b = model(x_b)
            logits = (z_a @ z_b.T) / tau
            labels = torch.arange(batch_size, device=device)
            loss = 0.5 * (F.cross_entropy(logits, labels) + F.cross_entropy(logits.T, labels))

            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
            total_loss += float(loss.item())
            steps += 1
        scheduler.step()

        if ep in (1, 10, 25, 40, epochs):
            print(f"[epoch {ep:02d}/{epochs}] loss={total_loss / max(1, steps):.4f} elapsed={time.time()-t0:.1f}s")
            if ep in (25, epochs):
                eval_recall(model, device, data[val_indices], [fonts[i] for i in val_indices])

    export_folded_weights_json(model, weights_out)
    # Also save native PyTorch checkpoint alongside scratch for CUDA bulk embedding inference
    ckpt_path = os.path.join(train_dir, "typo_cnn.pt")
    torch.save(model.state_dict(), ckpt_path)
    print(f"[train_font_cnn] Saved CUDA checkpoint -> {ckpt_path}")


def serve_cuda_infer(ckpt_path, port):
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = TypoCNN(emb_dim=128).to(device)
    model.load_state_dict(torch.load(ckpt_path, map_location=device))
    model.eval()
    print(f"[infer_server] CUDA model loaded on {device}, listening on 127.0.0.1:{port}", flush=True)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            # Raw bytes: B x (64*224) uint8
            frame_bytes = 64 * 224
            b = len(raw) // frame_bytes
            arr = np.frombuffer(raw[: b * frame_bytes], dtype=np.uint8).reshape(b, 1, 64, 224)
            with torch.no_grad():
                x = torch.from_numpy(arr.copy()).to(device).float() / 255.0
                emb = model(x).cpu().numpy()
            i8 = np.clip(np.round(emb * 127.0), -127, 127).astype(np.int8).tobytes()
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(i8)))
            self.end_headers()
            self.wfile.write(i8)

    HTTPServer(("127.0.0.1", port), Handler).serve_forever()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--train-dir", default="")
    ap.add_argument("--weights-out", default="font-vault/src/shared/font_cnn_weights.json")
    ap.add_argument("--epochs", type=int, default=55)
    ap.add_argument("--infer-ckpt", default="")
    ap.add_argument("--port", type=int, default=18942)
    args = ap.parse_args()
    if args.infer_ckpt:
        serve_cuda_infer(args.infer_ckpt, args.port)
    elif args.train_dir:
        train(args.train_dir, args.weights_out, epochs=args.epochs)
