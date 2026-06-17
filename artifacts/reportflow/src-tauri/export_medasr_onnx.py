#!/usr/bin/env python3
"""
Export MedASR model to ONNX format for use with ONNX Runtime in Rust.
Run this script once to download and export the model.
"""

import os
import sys
import argparse
from pathlib import Path

def export_medasr_onnx(output_dir: str, model_id: str = "google/medasr", opset: int = 17):
    """Export MedASR model to ONNX format."""
    try:
        import torch
        from transformers import AutoModelForCTC, AutoProcessor
        from transformers.onnx import export
        from transformers.onnx.utils import compute_effective_axis_dimension
        from transformers import PretrainedConfig
    except ImportError as e:
        print(f"Missing dependencies: {e}")
        print("Install with: pip install torch transformers[onnx] accelerate")
        sys.exit(1)

    output_path = Path(output_dir)
    output_path.mkdir(parents=True, exist_ok=True)

    print(f"Loading model: {model_id}")
    device = "cuda" if torch.cuda.is_available() else "cpu"
    print(f"Using device: {device}")

    # Load processor and model
    processor = AutoProcessor.from_pretrained(model_id)
    model = AutoModelForCTC.from_pretrained(model_id).to(device)
    model.eval()

    # Create dummy input for tracing
    # MedASR expects 16kHz audio, processor returns input_values
    dummy_audio = torch.randn(1, 16000)  # 1 second of audio at 16kHz
    inputs = processor(dummy_audio, sampling_rate=16000, return_tensors="pt")
    input_values = inputs.input_values.to(device)

    print(f"Input shape: {input_values.shape}")

    # Export to ONNX
    onnx_path = output_path / "medasr.onnx"
    print(f"Exporting to ONNX: {onnx_path}")

    # Use torch.onnx.export directly for more control
    torch.onnx.export(
        model,
        input_values,
        onnx_path,
        export_params=True,
        opset_version=opset,
        do_constant_folding=True,
        input_names=["input_values"],
        output_names=["logits"],
        dynamic_axes={
            "input_values": {0: "batch_size", 1: "sequence_length"},
            "logits": {0: "batch_size", 1: "sequence_length"},
        },
    )

    print("ONNX export complete!")

    # Verify the model
    import onnx
    onnx_model = onnx.load(str(onnx_path))
    onnx.checker.check_model(onnx_model)
    print("ONNX model verification passed!")

    # Save processor config for Rust side
    import json
    processor_config = {
        "feature_extractor_type": processor.feature_extractor.__class__.__name__,
        "sampling_rate": processor.feature_extractor.sampling_rate,
        "padding_value": processor.feature_extractor.padding_value,
        "return_attention_mask": getattr(processor.feature_extractor, "return_attention_mask", False),
    }
    with open(output_path / "processor_config.json", "w") as f:
        json.dump(processor_config, f, indent=2)

    # Save tokenizer/vocab for decoding
    tokenizer = processor.tokenizer
    vocab = tokenizer.get_vocab()
    with open(output_path / "vocab.json", "w") as f:
        json.dump(vocab, f, indent=2)

    # Save special tokens
    special_tokens = {
        "pad_token": tokenizer.pad_token,
        "pad_token_id": tokenizer.pad_token_id,
        "unk_token": tokenizer.unk_token,
        "unk_token_id": tokenizer.unk_token_id,
        "bos_token": tokenizer.bos_token,
        "bos_token_id": tokenizer.bos_token_id,
        "eos_token": tokenizer.eos_token,
        "eos_token_id": tokenizer.eos_token_id,
        "blank_token": tokenizer.pad_token,  # CTC blank token is typically pad
        "blank_token_id": tokenizer.pad_token_id,
    }
    with open(output_path / "special_tokens.json", "w") as f:
        json.dump(special_tokens, f, indent=2)

    print(f"All files saved to: {output_path}")
    return str(onnx_path)


def main():
    parser = argparse.ArgumentParser(description="Export MedASR to ONNX")
    parser.add_argument("--output-dir", default="./models", help="Output directory for ONNX model")
    parser.add_argument("--model-id", default="google/medasr", help="Hugging Face model ID")
    parser.add_argument("--opset", type=int, default=17, help="ONNX opset version")
    args = parser.parse_args()

    export_medasr_onnx(args.output_dir, args.model_id, args.opset)


if __name__ == "__main__":
    main()
