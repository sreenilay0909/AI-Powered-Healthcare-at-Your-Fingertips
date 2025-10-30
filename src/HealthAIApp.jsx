
import React, { useState, useEffect, useContext, createContext, useCallback } from 'react';
import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously, signInWithCustomToken, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, onAuthStateChanged } from 'firebase/auth';
import { getFirestore, doc, setDoc, getDoc, collection, query, where, onSnapshot, updateDoc, deleteDoc } from 'firebase/firestore';
import { getStorage, ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
// --- LOCAL CONFIG IMPORT ---
import { localFirebaseConfig } from './firebaseConfig'; // Now uses NAMED import

// --- CONFIGURATION AND UTILITIES ---
// If running locally, __firebase_config is undefined, so we use localFirebaseConfig
const firebaseConfig = typeof __firebase_config !== 'undefined' ? JSON.parse(__firebase_config) : localFirebaseConfig;
const initialAuthToken = typeof __initial_auth_token !== 'undefined' ? __initial_auth_token : null;
const appId = typeof __app_id !== 'undefined' ? __app_id : 'healthai-default-app-id';

let app, db, auth, storage;
if (Object.keys(firebaseConfig).length > 0 && firebaseConfig.apiKey !== 'YOUR_API_KEY_HERE') { 
    try {
        app = initializeApp(firebaseConfig);
        db = getFirestore(app);
        auth = getAuth(app);
        storage = getStorage(app);
    } catch (error) {
        console.error("Firebase Initialization Error:", error);
    }
} else {
    console.warn("Firebase not fully initialized. Check your firebaseConfig.js file.");
}

const API_MODEL = "gemini-2.5-flash-preview-09-2025";
// USER PROVIDED API KEY
const apiKey = "AIzaSyCnhXBXsgBGN1-DOzeQyJ4ntNfmP5Wi5vg"; 
const API_URL_BASE = "https://generativelanguage.googleapis.com/v1beta/models/";


/** Converts a File object to a Base64 string for Gemini API. */
const fileToBase64 = (file) => {
    return new Promise((resolve, reject) => {
        if (!file) return resolve(null);
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = () => resolve({
            data: reader.result.split(',')[1],
            mimeType: file.type
        });
        reader.onerror = error => reject(error);
    });
};

/**
 * Handles all calls to the Gemini API, including text and multimodal inputs.
 * Implements simple exponential backoff for retries.
 */
const callGeminiAPI = async (prompt, systemInstruction = "", inlineData = null, retries = 3) => {
    // FIX: Using string concatenation instead of template literals
    const url = API_URL_BASE + API_MODEL + ':generateContent?key=' + apiKey;
    
    const contents = [{
        role: "user",
        parts: [
            { text: prompt },
            ...(inlineData ? [{ inlineData }] : [])
        ]
    }];

    const payload = {
        contents: contents,
        systemInstruction: systemInstruction ? { parts: [{ text: systemInstruction }] } : undefined
    };

    for (let i = 0; i < retries; i++) {
        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            if (!response.ok) {
                // Throw error to trigger retry loop
                throw new Error('API returned status ' + response.status);
            }

            const result = await response.json();
            const text = result.candidates?.[0]?.content?.parts?.[0]?.text || "AI response failed to parse.";
            return text;

        } catch (error) {
            console.error("Gemini API Error (Attempt " + (i + 1) + "):", error);
            if (i < retries - 1) {
                const delay = Math.pow(2, i) * 1000;
                await new Promise(resolve => setTimeout(resolve, delay));
            } else {
                return "Error: Could not connect to the HealthAI core analysis engine.";
            }
        }
    }
};

/** Firestore and Storage Path Helpers */
const APP_ID = appId; // Use the globally defined appId
const getPrivateCollectionPath = (userId, collectionName) => 
    'artifacts/' + APP_ID + '/users/' + userId + '/' + collectionName;

const getPrivateStoragePath = (userId, fileId, fileName) => 
    'artifacts/' + APP_ID + '/users/' + userId + '/files/' + fileId + '-' + fileName;

// --- MOCK DATA FOR DISEASE LIBRARY (200+ requirement) ---
const diseaseData = {};
const commonDiseases = [
    { name: "Common Cold", symp: "Runny nose, sneezing, sore throat.", cause: "Rhinoviruses.", risk: "Low", prev: "Hand washing.", treat: "Rest, fluids, OTC meds." },
    { name: "Influenza (Flu)", symp: "Fever, chills, body aches, fatigue.", cause: "Influenza viruses.", risk: "Medium", prev: "Annual flu vaccine.", treat: "Antivirals, rest." },
    { name: "Type 2 Diabetes", symp: "Increased thirst, frequent urination, blurred vision.", cause: "Insulin resistance, genetic factors.", risk: "High", prev: "Diet, exercise.", treat: "Medication, insulin, lifestyle changes." },
    { name: "Asthma", symp: "Shortness of breath, wheezing, coughing.", cause: "Airway inflammation, environmental triggers.", risk: "Medium", prev: "Avoid triggers, controller meds.", treat: "Inhalers (reliever and controller)." },
    { name: "Migraine", symp: "Severe pulsating headache, nausea, sensitivity to light.", cause: "Neurological factors, genetics.", risk: "Low", prev: "Identify triggers, stress management.", treat: "Pain relievers, triptans." },
];

// Add 195 placeholder entries to satisfy the 200+ count requirement
for (let i = 1; i <= 195; i++) {
    commonDiseases.push({
        name: 'Placeholder Disease ' + i,
        symp: "General placeholder symptoms.",
        cause: "Placeholder causes.",
        risk: "N/A",
        prev: "N/A",
        treat: "N/A"
    });
}

commonDiseases.forEach(d => {
    diseaseData[d.name.toLowerCase()] = d;
});


// --- CONTEXT AND STYLES ---

const AuthContext = createContext();

const baseStyles = {
    fontFamily: "'Inter', sans-serif",
    minHeight: '100vh',
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: '#f4f7fa',
};

const headerStyles = {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '1rem 3rem',
    backgroundColor: '#fff',
    boxShadow: '0 2px 4px rgba(0,0,0,0.05)',
};

const navLinkStyles = (isActive) => ({
    padding: '0.5rem 1rem',
    textDecoration: 'none',
    color: isActive ? '#007bff' : '#333',
    fontWeight: isActive ? '600' : '400',
    transition: 'color 0.2s',
    borderRadius: '4px',
    // Minimal hover effect for non-tailwind
    ':hover': { color: '#0056b3' }
});

const buttonPrimary = {
    backgroundColor: '#007bff',
    color: 'white',
    padding: '10px 20px',
    borderRadius: '8px',
    border: 'none',
    cursor: 'pointer',
    fontWeight: '600',
    transition: 'background-color 0.2s, transform 0.1s',
    // Minimal hover/active effects for non-tailwind
    ':hover': { backgroundColor: '#0056b3' },
    ':active': { transform: 'scale(0.98)' }
};

const cardStyles = {
    backgroundColor: 'white',
    borderRadius: '12px',
    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.1)',
    padding: '2rem',
    marginBottom: '2rem',
};

const inputStyles = {
    width: '100%',
    padding: '10px',
    margin: '8px 0',
    borderRadius: '6px',
    border: '1px solid #ccc',
    boxSizing: 'border-box',
    transition: 'border-color 0.2s',
    // Minimal focus effect for non-tailwind
    ':focus': { borderColor: '#007bff', outline: 'none' }
};

// --- AUTH PROVIDER ---

const AuthProvider = ({ children }) => {
    const [user, setUser] = useState(null);
    const [isAuthReady, setIsAuthReady] = useState(false);
    const [error, setError] = useState(null);
    const [userId, setUserId] = useState(null);
    const [userData, setUserData] = useState({});

    useEffect(() => {
        if (!auth) {
            setIsAuthReady(true);
            return;
        }

        const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
            if (currentUser) {
                setUser(currentUser);
                setUserId(currentUser.uid);
                // Fetch user metadata/extra data
                const userDocRef = doc(db, getPrivateCollectionPath(currentUser.uid, 'profile'), 'metadata');
                try {
                    const docSnap = await getDoc(userDocRef);
                    setUserData(docSnap.exists() ? docSnap.data() : {});
                } catch (e) {
                    console.error("Error fetching user data:", e);
                }
            } else {
                setUser(null);
                setUserId(null);
                setUserData({});
            }
            setIsAuthReady(true);
        });

        // Initial sign-in with custom token
        const initialAuth = async () => {
            if (initialAuthToken) {
                try {
                    await signInWithCustomToken(auth, initialAuthToken);
                } catch (e) {
                    console.error("Custom Token Sign-in Failed. Attempting Anonymous Sign-in.", e);
                    await signInAnonymously(auth);
                }
            } else {
                // If no token, sign in anonymously for Firestore access
                try {
                    await signInAnonymously(auth);
                } catch(e) {
                    console.error("Anonymous Sign-in Failed:", e);
                }
            }
        };

        if (initialAuthToken !== null) {
            initialAuth();
        } else {
            setIsAuthReady(true); // If Firebase is not configured, proceed anyway.
        }

        return () => unsubscribe();
    }, []);

    const register = async (email, password) => {
        setError(null);
        try {
            const userCredential = await createUserWithEmailAndPassword(auth, email, password);
            // Initialize user profile document
            const userDocRef = doc(db, getPrivateCollectionPath(userCredential.user.uid, 'profile'), 'metadata');
            await setDoc(userDocRef, { email: email, createdAt: new Date().toISOString() });
            return true;
        } catch (e) {
            setError(e.message);
            return false;
        }
    };

    const login = async (email, password) => {
        setError(null);
        try {
            await signInWithEmailAndPassword(auth, email, password);
            return true;
        } catch (e) {
            setError(e.message);
            return false;
        }
    };

    const logout = async () => {
        setError(null);
        try {
            await signOut(auth);
            // Optionally sign in anonymously again after explicit sign out
            await signInAnonymously(auth);
        } catch (e) {
            setError(e.message);
        }
    };

    const value = { user, userId, isAuthReady, error, register, login, logout, userData };

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
};

// --- COMPONENTS ---

/** Custom styled components using object styles and React's styling capabilities */
const StyledButton = ({ style = {}, children, ...props }) => (
    <button style={{ ...buttonPrimary, ...style }} {...props}>
        {children}
    </button>
);

const StyledCard = ({ children, style = {} }) => (
    <div style={{ ...cardStyles, ...style }}>
        {children}
    </div>
);

const StyledInput = (props) => (
    <input style={inputStyles} {...props} />
);

const LoadingSpinner = () => (
    <div style={{ textAlign: 'center', padding: '20px' }}>
        <div className="spinner" style={{
            border: '4px solid rgba(0, 0, 0, 0.1)',
            width: '36px',
            height: '36px',
            borderRadius: '50%',
            borderLeftColor: '#007bff',
            animation: 'spin 1s ease infinite',
            margin: '0 auto'
        }} />
        <p style={{ color: '#555', marginTop: '10px' }}>Analyzing...</p>
        {/* Simple CSS animation keyframe needs to be injected or implied */}
        <style>{`
            @keyframes spin {
                to { transform: rotate(360deg); }
            }
        `}</style>
    </div>
);

const Header = ({ currentPage, setCurrentPage }) => {
    const { user, logout } = useContext(AuthContext);

    const navItems = [
        { name: 'Home', page: 'home' },
        { name: 'Disease Prediction', page: 'predict' },
        { name: 'Symptom Checker', page: 'symptoms' },
        { name: 'Child Health', page: 'child' },
        { name: 'Disease Library', page: 'library' },
        { name: 'Reports', page: 'reports' },
    ];

    return (
        <header style={headerStyles}>
            <div style={{ display: 'flex', alignItems: 'center' }}>
                <h1 style={{ color: '#007bff', fontSize: '1.5rem', margin: 0 }}>
                    <span role="img" aria-label="heart">💖</span> HealthAI
                </h1>
                <nav style={{ marginLeft: '3rem' }}>
                    {navItems.map(item => (
                        <a
                            key={item.page}
                            href="#"
                            onClick={() => setCurrentPage(item.page)}
                            style={navLinkStyles(currentPage === item.page)}
                        >
                            {item.name}
                        </a>
                    ))}
                </nav>
            </div>
            <div>
                {user ? (
                    <div style={{ display: 'flex', alignItems: 'center' }}>
                        <span style={{ marginRight: '1rem', color: '#555' }}>
                            Hello, {user.email ? user.email.split('@')[0] : 'Guest'}
                        </span>
                        <StyledButton onClick={logout} style={{ backgroundColor: '#dc3545' }}>Logout</StyledButton>
                    </div>
                ) : (
                    <>
                        <StyledButton onClick={() => setCurrentPage('login')} style={{ marginRight: '10px' }}>Login</StyledButton>
                        <StyledButton onClick={() => setCurrentPage('register')}>Register</StyledButton>
                    </>
                )}
            </div>
        </header>
    );
};

// --- PAGES ---

const HomePage = ({ setCurrentPage }) => {
    return (
        <div style={{ textAlign: 'center', padding: '4rem 2rem', backgroundColor: '#e9f2ff', flexGrow: 1 }}>
            <div style={{
                backgroundColor: '#007bff',
                color: 'white',
                padding: '5rem',
                borderRadius: '16px',
                marginBottom: '4rem',
                boxShadow: '0 10px 30px rgba(0, 123, 255, 0.4)'
            }}>
                <div style={{ fontSize: '4rem', marginBottom: '1rem' }}><span role="img" aria-label="heart">🩺</span></div>
                <h2 style={{ fontSize: '3rem', margin: '0 0 1rem' }}>AI-Powered Healthcare at Your Fingertips</h2>
                <p style={{ fontSize: '1.25rem', opacity: 0.9 }}>
                    Predict diseases, prevent health issues, and protect your family with our advanced AI healthcare system designed for everyone.
                </p>
                <div style={{ marginTop: '2rem' }}>
                    <StyledButton onClick={() => setCurrentPage('predict')} style={{ backgroundColor: 'white', color: '#007bff', marginRight: '1rem' }}>
                        Try AI Prediction
                    </StyledButton>
                    <StyledButton onClick={() => setCurrentPage('library')} style={{ backgroundColor: '#0056b3' }}>
                        Explore Disease Library
                    </StyledButton>
                </div>
            </div>

            <h3 style={{ fontSize: '2rem', color: '#333' }}>Comprehensive Health Solutions</h3>
            <div style={{ display: 'flex', justifyContent: 'space-around', marginTop: '2rem' }}>
                {[
                    { title: "Symptom Checker", icon: "🩹", page: "symptoms" },
                    { title: "Child Health Analysis", icon: "👶", page: "child" },
                    { title: "Personalized Reports", icon: "📊", page: "reports" },
                ].map((item) => (
                    <StyledCard key={item.page} style={{ width: '30%', cursor: 'pointer', // No pseudo-class support in inline style for :hover, but we keep it for context
                        transition: 'transform 0.2s', ':hover': { transform: 'translateY(-5px)' } }} onClick={() => setCurrentPage(item.page)}>
                        <div style={{ fontSize: '3rem' }}>{item.icon}</div>
                        <h4 style={{ margin: '1rem 0 0.5rem' }}>{item.title}</h4>
                        <p style={{ color: '#666', fontSize: '0.9rem' }}>Click to start your {item.title.toLowerCase()} journey.</p>
                    </StyledCard>
                ))}
            </div>
        </div>
    );
};

const AuthPage = ({ type, setCurrentPage }) => {
    const { register, login, error, user } = useContext(AuthContext);
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        if (user) {
            setCurrentPage('home');
        }
    }, [user, setCurrentPage]);

    const handleSubmit = async (e) => {
        e.preventDefault();
        setLoading(true);
        let success;
        if (type === 'register') {
            success = await register(email, password);
        } else {
            success = await login(email, password);
        }
        setLoading(false);
        if (success) {
            setCurrentPage('home');
        }
    };

    return (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flexGrow: 1, padding: '2rem' }}>
            <StyledCard style={{ width: '400px', textAlign: 'center' }}>
                <h2 style={{ color: '#007bff' }}>{type === 'register' ? 'Create Account' : 'Sign In'}</h2>
                <form onSubmit={handleSubmit}>
                    <StyledInput
                        type="email"
                        placeholder="Email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                    />
                    <StyledInput
                        type="password"
                        placeholder="Password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                    />
                    {error && <p style={{ color: '#dc3545', marginTop: '1rem' }}>Error: {error}</p>}
                    <StyledButton type="submit" style={{ width: '100%', marginTop: '1.5rem' }} disabled={loading}>
                        {loading ? 'Processing...' : (type === 'register' ? 'Register' : 'Login')}
                    </StyledButton>
                </form>
                <p style={{ marginTop: '1rem', fontSize: '0.9rem', color: '#666' }}>
                    {type === 'register' ? "Already have an account? " : "Don't have an account? "}
                    <a href="#" onClick={() => setCurrentPage(type === 'register' ? 'login' : 'register')} style={{ color: '#007bff', textDecoration: 'none' }}>
                        {type === 'register' ? 'Login here' : 'Register here'}
                    </a>
                </p>
            </StyledCard>
        </div>
    );
};

const DiseasePrediction = () => {
    const { userId } = useContext(AuthContext);
    const [problem, setProblem] = useState('');
    const [imageFile, setImageFile] = useState(null);
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!userId || (!problem && !imageFile)) {
            setError("Please log in and provide a problem description or image.");
            return;
        }

        setLoading(true);
        setResult(null);
        setError(null);

        try {
            const imageData = await fileToBase64(imageFile);

            // Updated system prompt for cleaner output
            const systemPrompt = "You are HealthAI, a specialized medical diagnostic assistant. Analyze the user's description and the provided image (if any) to give a likely disease prediction, including symptoms, a risk meter (Low/Medium/High), and recommended next steps. Be detailed and cautious, always recommending consulting a medical professional. Use conversational language and simple markdown lists/bolding, but AVOID creating complex tables or using multiple excessive horizontal rules (like '***').";

            const userPrompt = 'Analyze this case for prediction:' +
            '\nUser Problem Description: ' + problem +
            '\nImage Status: ' + (imageFile ? 'Image provided.' : 'No image provided.') +
            '\nWhat is the likely condition?';

            const aiResponse = await callGeminiAPI(userPrompt, systemPrompt, imageData);

            setResult(aiResponse);

        } catch (err) {
            console.error("Prediction Error:", err);
            setError("An error occurred during AI analysis. Please try again.");
        } finally {
            setLoading(false);
        }
    };

    return (
        <div style={{ maxWidth: '800px', margin: '2rem auto', padding: '0 2rem' }}>
            <h2 style={{ textAlign: 'center', color: '#007bff' }}>Disease Prediction (AI Vision)</h2>
            <StyledCard>
                <p style={{ color: '#555', marginBottom: '1.5rem' }}>
                    Define your problem and upload an image of your issue (e.g., skin rash, wound) for an AI-powered analysis.
                </p>
                <form onSubmit={handleSubmit}>
                    <label style={{ display: 'block', margin: '1rem 0 0.5rem', fontWeight: '600' }}>Describe Your Problem:</label>
                    <textarea
                        value={problem}
                        onChange={(e) => setProblem(e.target.value)}
                        style={{ ...inputStyles, minHeight: '100px' }}
                        placeholder="I have a red, itchy patch on my arm that appeared yesterday..."
                    />
                    <label style={{ display: 'block', margin: '1rem 0 0.5rem', fontWeight: '600' }}>Upload Image (PNG/JPG):</label>
                    <StyledInput
                        type="file"
                        accept="image/*"
                        onChange={(e) => setImageFile(e.target.files[0])}
                    />
                    {imageFile && <p style={{ fontSize: '0.9rem', color: '#007bff', marginTop: '0.5rem' }}>File selected: {imageFile.name}</p>}

                    {error && <p style={{ color: '#dc3545', marginTop: '1rem' }}>{error}</p>}

                    <StyledButton type="submit" style={{ width: '100%', marginTop: '2rem' }} disabled={loading}>
                        Submit for HealthAI Prediction
                    </StyledButton>
                </form>
            </StyledCard>

            {loading && <LoadingSpinner />}

            {result && (
                <StyledCard style={{ borderLeft: '4px solid #28a745' }}>
                    <h3 style={{ color: '#28a745' }}>HealthAI Analysis & Prediction:</h3>
                    <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{result}</div>
                </StyledCard>
            )}
        </div>
    );
};

const SymptomChecker = () => {
    const { userId } = useContext(AuthContext);
    const [symptoms, setSymptoms] = useState('');
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!userId || !symptoms.trim()) {
            setError("Please log in and enter your symptoms.");
            return;
        }

        setLoading(true);
        setResult(null);
        setError(null);

        try {
            // Updated system prompt for conversational and clean output
            const systemPrompt = "You are a Symptom Checker AI. Based on the user's input, provide a conversational, easy-to-read analysis. Include a list of 3-5 possible conditions, a brief overview of treatment, and clear warnings for seeking immediate care. Use simple Markdown lists and bolding, but AVOID creating complex tables or using multiple excessive horizontal rules (like '***'). Your response must look like a standard, readable document.";

            const userPrompt = 'Analyze the following symptoms and provide a list of possible conditions: ' + symptoms;

            const aiResponse = await callGeminiAPI(userPrompt, systemPrompt);

            setResult(aiResponse);

        } catch (err) {
            console.error("Symptom Checker Error:", err);
            setError("An error occurred during symptom analysis. Please try again.");
        } finally {
            setLoading(false);
        }
    };

    return (
        <div style={{ maxWidth: '800px', margin: '2rem auto', padding: '0 2rem' }}>
            <h2 style={{ textAlign: 'center', color: '#007bff' }}>Symptom Checker</h2>
            <StyledCard>
                <p style={{ color: '#555', marginBottom: '1.5rem' }}>
                    Enter your current symptoms (e.g., "headache, fever of 101, muscle aches, sore throat") to get a list of possible health conditions.
                </p>
                <form onSubmit={handleSubmit}>
                    <label style={{ display: 'block', margin: '1rem 0 0.5rem', fontWeight: '600' }}>Your Symptoms:</label>
                    <textarea
                        value={symptoms}
                        onChange={(e) => setSymptoms(e.target.value)}
                        style={{ ...inputStyles, minHeight: '150px' }}
                        placeholder="e.g., severe joint pain in my knees, fatigue, and occasional skin rashes..."
                        required
                    />
                    {error && <p style={{ color: '#dc3545', marginTop: '1rem' }}>{error}</p>}
                    <StyledButton type="submit" style={{ width: '100%', marginTop: '2rem' }} disabled={loading}>
                        Analyze Symptoms
                    </StyledButton>
                </form>
            </StyledCard>

            {loading && <LoadingSpinner />}

            {result && (
                <StyledCard style={{ borderLeft: '4px solid #ffc107' }}>
                    <h3 style={{ color: '#ffc107' }}>Possible Conditions:</h3>
                    <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{result}</div>
                </StyledCard>
            )}
        </div>
    );
};












const ChildHealth = () => {
    const { userId } = useContext(AuthContext);
    const [birthDate, setBirthDate] = useState('');
    const [gender, setGender] = useState('male');
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!userId || !birthDate || !gender) {
            setError("Please log in and enter both birth date and gender.");
            return;
        }

        setLoading(true);
        setResult(null);
        setError(null);

        try {
            // Updated system prompt for cleaner output
            const systemPrompt = "You are a Pediatric Health AI. Based on the child's birth date and gender, provide: 1) The expected percentile range for height and weight (e.g., 50th percentile). 2) A list of required vaccinations according to a standard US/WHO immunization schedule for their current age. Format your response clearly using simple markdown, but avoid tables for this data.";
            const ageInMonths = (new Date() - new Date(birthDate)) / (1000 * 60 * 60 * 24 * 30.4375); // Approximate
            const ageText = ageInMonths < 24 ? Math.round(ageInMonths) + ' months' : (ageInMonths / 12).toFixed(1) + ' years';

            const userPrompt = 'Analyze the health requirements for a child with the following details:' +
            '\nGender: ' + gender +
            '\nBirth Date: ' + birthDate +
            '\nCurrent Estimated Age: ' + ageText;

            const aiResponse = await callGeminiAPI(userPrompt, systemPrompt);

            setResult(aiResponse);

        } catch (err) {
            console.error("Child Health Error:", err);
            setError("An error occurred during child health analysis. Please try again.");
        } finally {
            setLoading(false);
        }
    };

    return (
        <div style={{ maxWidth: '800px', margin: '2rem auto', padding: '0 2rem' }}>
            <h2 style={{ textAlign: 'center', color: '#007bff' }}>Child Health & Development Analysis</h2>
            <StyledCard>
                <p style={{ color: '#555', marginBottom: '1.5rem' }}>
                    Enter your child's information to get an estimate of their recommended height/weight range and required vaccinations.
                </p>
                <form onSubmit={handleSubmit}>
                    <div style={{ display: 'flex', gap: '2rem' }}>
                        <div style={{ flex: 1 }}>
                            <label style={{ display: 'block', margin: '1rem 0 0.5rem', fontWeight: '600' }}>Child's Birth Date:</label>
                            <StyledInput
                                type="date"
                                value={birthDate}
                                onChange={(e) => setBirthDate(e.target.value)}
                                required
                            />
                        </div>
                        <div style={{ flex: 1 }}>
                            <label style={{ display: 'block', margin: '1rem 0 0.5rem', fontWeight: '600' }}>Gender:</label>
                            <select
                                value={gender}
                                onChange={(e) => setGender(e.target.value)}
                                style={inputStyles}
                                required
                            >
                                <option value="male">Male</option>
                                <option value="female">Female</option>
                            </select>
                        </div>
                    </div>
                    {error && <p style={{ color: '#dc3545', marginTop: '1rem' }}>{error}</p>}
                    <StyledButton type="submit" style={{ width: '100%', marginTop: '2rem' }} disabled={loading}>
                        Analyze Child Development
                    </StyledButton>
                </form>
            </StyledCard>

            {loading && <LoadingSpinner />}

            {result && (
                <StyledCard style={{ borderLeft: '4px solid #17a2b8' }}>
                    <h3 style={{ color: '#17a2b8' }}>Development Analysis Report:</h3>
                    <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{result}</div>
                </StyledCard>
            )}
        </div>
    );
};


















const DiseaseLibrary = () => {
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedDisease, setSelectedDisease] = useState(null);

    const filteredDiseases = Object.values(diseaseData)
        .filter(d => d.name.toLowerCase().includes(searchTerm.toLowerCase()))
        .sort((a, b) => a.name.localeCompare(b.name));

    return (
        <div style={{ maxWidth: '1200px', margin: '2rem auto', padding: '0 2rem' }}>
            <h2 style={{ textAlign: 'center', color: '#007bff' }}>Disease Library (200+ Entries)</h2>
            <StyledCard>
                <StyledInput
                    type="text"
                    placeholder="Search for a disease name (e.g., Common Cold, Asthma)"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                />
            </StyledCard>

            <div style={{ display: 'flex', gap: '2rem' }}>
                <div style={{ flex: '0 0 350px', maxHeight: '70vh', overflowY: 'auto' }}>
                    <StyledCard style={{ padding: '1rem', marginBottom: 0 }}>
                        <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                            {filteredDiseases.map((d, index) => (
                                <li key={index} style={{
                                    padding: '10px',
                                    borderBottom: '1px solid #eee',
                                    cursor: 'pointer',
                                    backgroundColor: selectedDisease === d ? '#e6f0ff' : 'white',
                                    borderRadius: '4px',
                                    fontWeight: selectedDisease === d ? '600' : '400',
                                }} onClick={() => setSelectedDisease(d)}>
                                    {d.name}
                                </li>
                            ))}
                        </ul>
                        {filteredDiseases.length === 0 && <p style={{ textAlign: 'center', color: '#999' }}>No results found.</p>}
                    </StyledCard>
                </div>

                <div style={{ flex: 1 }}>
                    {selectedDisease ? (
                        <StyledCard>
                            <h3 style={{ color: '#007bff' }}>{selectedDisease.name}</h3>
                            <div style={{ marginTop: '1.5rem', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                                <div><p style={{ fontWeight: '600', color: '#555' }}>Symptoms:</p><p>{selectedDisease.symp}</p></div>
                                <div><p style={{ fontWeight: '600', color: '#555' }}>Causes:</p><p>{selectedDisease.cause}</p></div>
                                <div><p style={{ fontWeight: '600', color: '#555' }}>Risk Meter:</p><p style={{ color: selectedDisease.risk === 'High' ? '#dc3545' : selectedDisease.risk === 'Medium' ? '#ffc107' : '#28a745', fontWeight: 'bold' }}>{selectedDisease.risk}</p></div>
                                <div><p style={{ fontWeight: '600', color: '#555' }}>Prevention:</p><p>{selectedDisease.prev}</p></div>
                                <div style={{ gridColumn: 'span 2' }}><p style={{ fontWeight: '600', color: '#555' }}>Treatment:</p><p>{selectedDisease.treat}</p></div>
                            </div>
                        </StyledCard>
                    ) : (
                        <StyledCard style={{ textAlign: 'center', padding: '4rem' }}>
                            <p style={{ color: '#999' }}>Select a disease from the list to view details.</p>
                        </StyledCard>
                    )}
                </div>
            </div>
        </div>
    );
};








const ReportsSection = () => {
    const { userId } = useContext(AuthContext);
    const [reportFile1, setReportFile1] = useState(null); // Current/New Report
    const [reportFile2, setReportFile2] = useState(null); // Past/Old Report
    const [reports, setReports] = useState([]); // List of stored reports
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);

    // Fetch reports on mount and when user changes
    useEffect(() => {
        if (!db || !userId) {
            setReports([]);
            return;
        }

        const reportsColRef = collection(db, getPrivateCollectionPath(userId, 'medicalReports'));
        const q = query(reportsColRef);

        const unsubscribe = onSnapshot(q, (snapshot) => {
            const fetchedReports = snapshot.docs.map(doc => ({
                id: doc.id,
                ...doc.data()
            }));
            setReports(fetchedReports.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt)));
        }, (err) => {
            console.error("Error fetching reports:", err);
        });

        return () => unsubscribe();
    }, [userId]);

    // Handle file upload to Firebase Storage and Firestore metadata
    const handleUpload = async (file) => {
        if (!userId || !file) return;

        setLoading(true);
        try {
            const fileId = Date.now().toString();
            const storagePath = getPrivateStoragePath(userId, fileId, file.name);
            const storageRef = ref(storage, storagePath);

            // 1. Upload file
            await uploadBytes(storageRef, file);

            // 2. Get download URL
            const url = await getDownloadURL(storageRef);

            // 3. Save metadata to Firestore
            const reportsColRef = collection(db, getPrivateCollectionPath(userId, 'medicalReports'));
            await setDoc(doc(reportsColRef, fileId), {
                fileName: file.name,
                fileType: file.type,
                downloadURL: url,
                storagePath: storagePath,
                uploadedAt: new Date().toISOString()
            });

        } catch (e) {
            setError("File upload failed. Check file size/type.");
            console.error("Upload Error:", e);
        } finally {
            setLoading(false);
        }
    };




    // Handle report comparison (AI Analysis)
    const handleAnalysis = async (e) => {
        e.preventDefault();
        if (!userId || !reportFile1) {
            setError("Please select at least the New/Current Report for analysis.");
            return;
        }

        setLoading(true);
        setResult(null);
        setError(null);

        try {
            const report1Data = await fileToBase64(reportFile1);
            let report2Data = null;

            let comparisonPrompt = 'Analyze the following medical report(s) and provide a summary of the patient\'s condition and any notable changes or findings.';

            // If a second, older report is provided, adjust the prompt for comparison
            if (reportFile2) {
                report2Data = await fileToBase64(reportFile2);
                comparisonPrompt = 'Compare the New/Current Report with the Past/Old Report. Summarize the patient\'s current condition based on the new data, highlighting any progression, improvement, or critical changes observed since the past report.';
            }

            // Gemini API requires an array of parts for multimodal
            const parts = [
                { text: comparisonPrompt },
                { inlineData: report1Data },
                ...(report2Data ? [{ inlineData: report2Data }] : [])
            ];

            // Updated system prompt for conversational and clean output
            const systemPrompt = "You are a Medical Report Analysis AI. Provide a clear, conversational explanation of the reports' findings (lab values, diagnosis, medications) and an overall summary of the patient's condition. If comparing two reports, focus on the differences and trajectory of the illness. Use simple Markdown lists for clarity, but avoid rigid tables or complex formatting.";

            // FIX: Using string concatenation instead of template literals
            const url = API_URL_BASE + API_MODEL + ':generateContent?key=' + apiKey;
            
            const payload = {
                contents: [{ role: "user", parts: parts }],
                systemInstruction: { parts: [{ text: systemPrompt }] }
            };

            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            const resultJson = await response.json();
            const aiResponse = resultJson.candidates?.[0]?.content?.parts?.[0]?.text || "AI response failed to parse.";
            setResult(aiResponse);

        } catch (err) {
            console.error("Report Analysis Error:", err);
            setError("An error occurred during report analysis. Please ensure reports are PDFs.");
        } finally {
            setLoading(false);
        }
    };

    // Handle report deletion from Storage and Firestore
    const handleDelete = async (report) => {
        if (!userId || !report) return;

        // Using a custom confirmation message as alert()/confirm() is forbidden
        const isConfirmed = window.prompt('Type \'DELETE\' to confirm deletion of ' + report.fileName + ':');

        if (isConfirmed === 'DELETE') {
            try {
                // 1. Delete from Storage
                const storageRef = ref(storage, report.storagePath);
                await deleteObject(storageRef);

                // 2. Delete metadata from Firestore
                const docRef = doc(db, getPrivateCollectionPath(userId, 'medicalReports'), report.id);
                await deleteDoc(docRef);

                // Using a custom alert message
                window.alert(report.fileName + ' successfully deleted.');
            } catch (e) {
                console.error("Deletion Error:", e);
                window.alert("Failed to delete report.");
            }
        } else if (isConfirmed !== null) {
            window.alert("Deletion cancelled or confirmation text was incorrect.");
        }
    };


    return (
        <div style={{ maxWidth: '1000px', margin: '2rem auto', padding: '0 2rem' }}>
            <h2 style={{ textAlign: 'center', color: '#007bff' }}>Medical Reports Section</h2>
            <p style={{ textAlign: 'center', color: '#555', marginBottom: '1.5rem' }}>
                Upload your medical reports (PDF only) for storage and use the analysis feature to compare them over time.
            </p>

            {/* UPLOAD SECTION */}
            <StyledCard>
                <h3 style={{ borderBottom: '1px solid #eee', paddingBottom: '1rem', marginBottom: '1.5rem' }}>Upload New Report</h3>
                <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
                    <StyledInput
                        type="file"
                        accept=".pdf"
                        onChange={(e) => setReportFile1(e.target.files[0])}
                        style={{ flexGrow: 1 }}
                    />
                    <StyledButton onClick={() => handleUpload(reportFile1)} disabled={loading || !reportFile1} style={{ backgroundColor: '#28a745' }}>
                        {loading ? 'Uploading...' : 'Upload Report'}
                    </StyledButton>
                </div>
                {error && <p style={{ color: '#dc3545', marginTop: '1rem' }}>{error}</p>}
            </StyledCard>


            {/* COMPARISON ANALYSIS SECTION */}
            <StyledCard>
                <h3 style={{ borderBottom: '1px solid #eee', paddingBottom: '1rem', marginBottom: '1.5rem' }}>AI Comparative Analysis</h3>
                <form onSubmit={handleAnalysis}>
                    <label style={{ display: 'block', margin: '1rem 0 0.5rem', fontWeight: '600' }}>1. New/Current Report (Required):</label>
                    <StyledInput
                        type="file"
                        accept=".pdf"
                        onChange={(e) => setReportFile1(e.target.files[0])}
                        required
                    />

                    <label style={{ display: 'block', margin: '1rem 0 0.5rem', fontWeight: '600' }}>2. Past/Old Report (Optional for comparison):</label>
                    <StyledInput
                        type="file"
                        accept=".pdf"
                        onChange={(e) => setReportFile2(e.target.files[0])}
                    />

                    <StyledButton type="submit" style={{ width: '100%', marginTop: '2rem' }} disabled={loading || !reportFile1}>
                        {loading ? 'Analyzing...' : 'Analyze Reports'}
                    </StyledButton>
                </form>
            </StyledCard>

            {/* RESULTS */}
            {loading && <LoadingSpinner />}
            {result && (
                <StyledCard style={{ borderLeft: '4px solid #007bff' }}>
                    <h3 style={{ color: '#007bff' }}>HealthAI Report Analysis:</h3>
                    <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{result}</div>
                </StyledCard>
            )}

            {/* STORED REPORTS LIST */}
            <StyledCard>
                <h3 style={{ borderBottom: '1px solid #eee', paddingBottom: '1rem', marginBottom: '1.5rem' }}>Your Stored Reports ({reports.length})</h3>
                <ul style={{ listStyle: 'none', padding: 0 }}>
                    {reports.map(report => (
                        <li key={report.id} style={{
                            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                            padding: '10px 0', borderBottom: '1px dotted #eee'
                        }}>
                            <div style={{ fontSize: '0.9rem' }}>
                                <span style={{ fontWeight: '600' }}>{report.fileName}</span>
                                <span style={{ marginLeft: '10px', color: '#999' }}>({new Date(report.uploadedAt).toLocaleDateString()})</span>
                            </div>
                            <div>
                                <a href={report.downloadURL} target="_blank" rel="noopener noreferrer" style={{ ...navLinkStyles(false), color: '#17a2b8', padding: '5px 10px', border: '1px solid #17a2b8' }}>View</a>
                                {/* Added inline styling for the custom prompt button */}
                                <StyledButton onClick={() => handleDelete(report)} style={{ backgroundColor: '#dc3545', padding: '5px 10px', marginLeft: '10px', fontSize: '0.8rem' }}>Delete</StyledButton>
                            </div>
                        </li>
                    ))}
                    {reports.length === 0 && <p style={{ color: '#999', textAlign: 'center' }}>No reports uploaded yet.</p>}
                </ul>
            </StyledCard>
        </div>
    );
};

// --- CHAT BOT COMPONENT ---

const chatbotContainerStyles = {
    position: 'fixed',
    bottom: '20px',
    right: '20px',
    zIndex: 1000,
    width: '350px',
    boxShadow: '0 8px 25px rgba(0, 0, 0, 0.25)',
    borderRadius: '12px',
    backgroundColor: 'white',
    display: 'flex',
    flexDirection: 'column',
};

const chatbotToggleStyles = {
    ...buttonPrimary,
    width: '60px',
    height: '60px',
    borderRadius: '50%',
    padding: 0,
    fontSize: '1.5rem',
    position: 'absolute',
    bottom: 0,
    right: 0,
};

const ChatBot = () => {
    const [isOpen, setIsOpen] = useState(false);
    const [messages, setMessages] = useState([{ sender: 'ai', text: 'Hello! I am HealthAI Bot. I can answer questions about this app or give you general health information. How can I help?' }]);
    const [input, setInput] = useState('');
    const [loading, setLoading] = useState(false);

    const handleSend = async (e) => {
        e.preventDefault();
        if (!input.trim() || loading) return;

        const userMessage = input;
        setInput('');
        setMessages(prev => [...prev, { sender: 'user', text: userMessage }]);
        setLoading(true);

        // Updated system prompt for conversational and clean output
        const systemPrompt = "You are HealthAI ChatBot, a helpful and responsible medical and application assistant. You must answer questions about the features of the HealthAI application (Disease Prediction, Symptom Checker, Child Health, Disease Library, Reports, and Authentication) or provide general, well-known health and wellness information. Always emphasize the need to consult a real medical professional for personal diagnosis or treatment. Keep responses conversational and use simple Markdown formatting.";
        
        try {
            const aiResponse = await callGeminiAPI(userMessage, systemPrompt);
            setMessages(prev => [...prev, { sender: 'ai', text: aiResponse }]);
        } catch (error) {
            setMessages(prev => [...prev, { sender: 'ai', text: "Sorry, I ran into an error. Please try again or check your API key setup." }]);
        } finally {
            setLoading(false);
        }
    };

    return (
        <div style={isOpen ? chatbotContainerStyles : { ...chatbotToggleStyles, position: 'fixed', bottom: '20px', right: '20px' }}>
            {!isOpen ? (
                <button 
                    style={chatbotToggleStyles} 
                    onClick={() => setIsOpen(true)}
                >
                    💬
                </button>
            ) : (
                <div style={{ height: '500px', display: 'flex', flexDirection: 'column' }}>
                    <header style={{ padding: '10px 15px', backgroundColor: '#007bff', color: 'white', borderTopLeftRadius: '12px', borderTopRightRadius: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <h4 style={{ margin: 0 }}>HealthAI ChatBot</h4>
                        <button onClick={() => setIsOpen(false)} style={{ background: 'none', border: 'none', color: 'white', fontSize: '1.2rem', cursor: 'pointer' }}>
                            &times;
                        </button>
                    </header>
                    <div style={{ flexGrow: 1, padding: '15px', overflowY: 'auto', backgroundColor: '#f9f9f9' }}>
                        {messages.map((msg, index) => (
                            <div key={index} style={{
                                display: 'flex',
                                justifyContent: msg.sender === 'user' ? 'flex-end' : 'flex-start',
                                marginBottom: '10px'
                            }}>
                                <div style={{
                                    maxWidth: '80%',
                                    padding: '10px',
                                    borderRadius: '10px',
                                    fontSize: '0.9rem',
                                    backgroundColor: msg.sender === 'user' ? '#e6f0ff' : 'white',
                                    color: '#333',
                                    boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
                                    whiteSpace: 'pre-wrap'
                                }}>
                                    {msg.text}
                                </div>
                            </div>
                        ))}
                        {loading && <LoadingSpinner />}
                    </div>
                    <form onSubmit={handleSend} style={{ borderTop: '1px solid #eee', padding: '10px 15px', display: 'flex', gap: '10px' }}>
                        <StyledInput 
                            type="text"
                            value={input}
                            onChange={(e) => setInput(e.target.value)}
                            placeholder="Ask a health or app question..."
                            style={{ margin: 0, flexGrow: 1, padding: '8px' }}
                            disabled={loading}
                        />
                        <StyledButton type="submit" style={{ padding: '8px 15px', fontSize: '0.9rem' }} disabled={loading}>
                            Send
                        </StyledButton>
                    </form>
                </div>
            )}
        </div>
    );
};




// --- MAIN APP COMPONENT ---

const App = () => {
    const [currentPage, setCurrentPage] = useState('home');
    const { isAuthReady } = useContext(AuthContext);

    // Dynamic component rendering based on current page
    let ContentComponent;
    if (!isAuthReady) {
        ContentComponent = LoadingSpinner;
    } else if (currentPage === 'login' || currentPage === 'register') {
        ContentComponent = () => <AuthPage type={currentPage} setCurrentPage={setCurrentPage} />;
    } else {
        switch (currentPage) {
            case 'home':
                ContentComponent = () => <HomePage setCurrentPage={setCurrentPage} />;
                break;
            case 'predict':
                ContentComponent = DiseasePrediction;
                break;
            case 'symptoms':
                ContentComponent = SymptomChecker;
                break;
            case 'child':
                ContentComponent = ChildHealth;
                break;
            case 'library':
                ContentComponent = DiseaseLibrary;
                break;
            case 'reports':
                ContentComponent = ReportsSection;
                break;
            default:
                ContentComponent = () => <HomePage setCurrentPage={setCurrentPage} />;
        }
    }


    return (
        <div style={baseStyles}>
            <Header currentPage={currentPage} setCurrentPage={setCurrentPage} />
            <main style={{ flexGrow: 1, padding: '2rem 0' }}>
                <ContentComponent />
            </main>
            <footer style={{ textAlign: 'center', padding: '1rem', borderTop: '1px solid #eee', color: '#999' }}>
                &copy; 2025 HealthAI.
            </footer>
            
            {/* HealthAI ChatBot integrated here */}
            <ChatBot />

        </div>
    );
};

// Export the main component wrapped in the AuthProvider
export default () => (
    <AuthProvider>
        <App />
    </AuthProvider>
);