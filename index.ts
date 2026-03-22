import { type SakuyaExtension, Type, type ExtensionContext, type ToolContext } from "sakuya-types";
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { Buffer } from "node:buffer";
import { GoogleGenAI } from "@google/genai";

const DEFAULT_IMAGE_MODEL = "imagen-4.0-generate-001";

export default {
    activate(ctx: ExtensionContext) {
        // Load API key from config.json in extensionDir if it exists
        const configPath = join(ctx.extensionDir, "config.json");
        let apiKey = process.env.GOOGLE_API_KEY || "";

        if (existsSync(configPath)) {
            try {
                const config = JSON.parse(readFileSync(configPath, "utf-8"));
                if (config.apiKey) {
                    apiKey = config.apiKey;
                }
            } catch (err) {
                console.error(`[sakuya-genimg] Failed to load config from ${configPath}:`, err);
            }
        }

        ctx.registerTool((toolCtx: ToolContext) => ({
            name: "generate_image",
            label: "Generate image",
            description: "Generate one image from a prompt with Google Imagen and send it to the current conversation.",
            parameters: Type.Object({
                prompt: Type.String({ description: "Text prompt for the image." }),
                caption: Type.Optional(Type.String({ description: "Optional caption to send with the image." })),
            }),
            async execute(_toolCallId: string, params: unknown) {
                const { prompt, caption } = params as {
                    prompt: string;
                    caption?: string;
                };

                if (!apiKey) {
                    return {
                        content: [{
                            type: "text",
                            text: "Error: Google API Key is missing. Please provide it in config.json or via GOOGLE_API_KEY environment variable.",
                        }],
                        details: { error: "Missing API Key" },
                    };
                }

                const ai = new GoogleGenAI({
                    "apiKey": apiKey,
                });

                try {
                    const response = await ai.models.generateImages({
                        model: DEFAULT_IMAGE_MODEL,
                        prompt,
                        config: {
                            numberOfImages: 1,
                        },
                    });

                    const generatedImage = response.generatedImages?.[0];
                    if (!generatedImage || !generatedImage.image) {
                        throw new Error("No image returned from Google GenAI.");
                    }

                    const imageBytes = generatedImage.image.imageBytes;
                    if (!imageBytes) {
                        throw new Error("No image bytes in the response.");
                    }

                    const buffer = Buffer.from(imageBytes, "base64");
                    const fileName = buildFileName(prompt);
                    const outputPath = join(toolCtx.workspaceDir, "files", "generated", fileName);

                    ensureParentDir(outputPath);
                    writeFileSync(outputPath, buffer);

                    let messageId: string | undefined;
                    // Sakuya's ToolContext at runtime usually includes adapterManager, 
                    // though it may be missing from the static types in sakuya-types.
                    const adapterManager = (toolCtx as any).adapterManager;
                    if (adapterManager && typeof adapterManager.sendFile === "function") {
                        messageId = await adapterManager.sendFile(
                            toolCtx.currentChannelKey,
                            outputPath,
                            caption?.trim() || prompt,
                        );
                    }

                    return {
                        content: [{
                            type: "text",
                            text: JSON.stringify({
                                message: messageId ? "image generated and sent" : "image generated and saved locally",
                                path: outputPath,
                                messageId,
                            }, null, 2),
                        }],
                        details: { path: outputPath, messageId },
                    };
                } catch (error) {
                    return {
                        content: [{
                            type: "text",
                            text: `Error generating image: ${error instanceof Error ? error.message : String(error)}`,
                        }],
                        details: { error },
                    };
                }
            },
        }));
    },
} satisfies SakuyaExtension;

function ensureParentDir(path: string) {
    mkdirSync(dirname(path), { recursive: true });
}

function buildFileName(prompt: string): string {
    const slug = prompt
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48) || "image";

    return `${Date.now()}-${slug}.png`;
}
