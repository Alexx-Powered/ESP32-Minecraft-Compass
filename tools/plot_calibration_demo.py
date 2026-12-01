"""Draw the independent heading sweep exported by test_calibration --csv."""
import argparse
import csv
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sweep", type=Path)
    parser.add_argument("figure", type=Path)
    args = parser.parse_args()
    with args.sweep.open(newline="", encoding="utf-8") as source:
        rows = list(csv.DictReader(source))

    def column(name):
        return [float(row[name]) for row in rows]

    fig, (field, error) = plt.subplots(
        1, 2, figsize=(10, 4.1), width_ratios=(1, 1.35), layout="constrained"
    )
    for key, label, color in (
        ("raw", "Raw", "#af552e"),
        ("corrected", "Calibrated", "#007370"),
    ):
        x = column(key + "_x_mg")
        y = column(key + "_y_mg")
        field.plot(x + x[:1], y + y[:1], color=color, lw=2, label=label)
        error.plot(column("reference_deg"), column(key + "_error_deg"),
                   color=color, lw=2, label=label)
    field.set(title="Horizontal field", xlabel="X (mG)", ylabel="Y (mG)",
              aspect="equal")
    error.set(title="Heading error", xlabel="Reference heading (degrees)",
              ylabel="Signed error (degrees)", xlim=(0, 360),
              xticks=[0, 90, 180, 270, 360])
    for ax in (field, error):
        ax.axhline(0, color="#81888c", linewidth=0.7, zorder=0)
        ax.grid(alpha=0.15)
        ax.spines[["top", "right"]].set_visible(False)
    error.legend(loc="upper right", frameon=False)
    fig.suptitle("Uneven-speed calibration  /  360 independent synthetic headings",
                 fontsize=14, fontweight="semibold")
    fig.savefig(args.figure, dpi=145, facecolor="white")
    plt.close(fig)


if __name__ == "__main__":
    main()
