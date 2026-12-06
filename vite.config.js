import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import glsl from 'vite-plugin-glsl'

// https://vitejs.dev/config/
export default defineConfig({
	plugins: [
		react(),
		tailwindcss(),
		glsl(),
	],
	server: {
		host: true,
	},
	resolve: {
		dedupe: ['three'],
	},
	build: {
		rollupOptions: {
			output: {
				manualChunks: {
					three: ['three'],
					r3f: ['@react-three/fiber', '@react-three/drei'],
					ui: ['react', 'react-dom', 'leva', 'zustand'],
				},
			},
		},
	},
})
