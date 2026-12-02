# List available recipes
default:
    @just --list

# Install Node and Python (uv) dependencies
setup:
    npm ci
    uv venv --allow-existing backend/.venv
    uv pip install --python backend/.venv/bin/python -r backend/requirements.txt

# Launch Electron in dev mode (auto-spawns backend/.venv)
dev:
    npm start

# Run frontend and backend tests
test:
    npm test
    cd backend && .venv/bin/python -m pytest -v

# Run only the Python backend standalone with auto-reload
backend:
    cd backend && .venv/bin/uvicorn main:app --reload --port 5123

# Build a packaged release
build:
    uv pip install --python backend/.venv/bin/python pyinstaller
    npm run build
